import datetime as dt
import json
import stat
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import traffic


def config():
    return {
        "interface": "eth0",
        "turn_ipv4": "203.0.113.2",
        "unmetered_ipv4": ["10.10.0.0/16"],
        "relay_min_port": 49160,
        "relay_max_port": 49259,
        "rate_mbit": 1000,
        "warning_gib": 4500,
        "cutoff_gib": 5500,
    }


def timestamp(value):
    return dt.datetime.fromisoformat(value).replace(tzinfo=dt.timezone.utc).timestamp()


def previous():
    return {
        "version": 1,
        "month": "2026-11",
        "used": 1000,
        "boot": "boot-a",
        "generation": "counter-a",
        "counter": 100,
        "time": timestamp("2026-11-11T12:00:00"),
        "blocked": False,
        "warning": False,
    }


def sample():
    return {
        "boot": "boot-a",
        "generation": "counter-a",
        "counter": 200,
        "time": timestamp("2026-11-11T12:00:15"),
        "interface_tx": 500,
    }


class AccountingTests(unittest.TestCase):
    def test_counts_deltas_without_counting_previous_usage_twice(self):
        first = traffic.advance(previous(), sample(), config())
        self.assertEqual(first["used"], 1100)
        self.assertEqual(traffic.advance(first, sample(), config())["used"], 1100)
        self.assertEqual(first["lease"], 60)

    def test_cutoff_reserves_the_next_lease_and_latches(self):
        old = previous() | {"used": 5500 * traffic.GIB - traffic.GIB}
        result = traffic.advance(old, sample(), config())
        self.assertTrue(result["blocked"])
        self.assertEqual(result["lease"], 0)
        # Restarting with a higher configured cutoff must not silently reopen it.
        result = traffic.advance(result, sample(), config() | {"cutoff_gib": 6000})
        self.assertTrue(result["blocked"])

    def test_warning_does_not_block_traffic(self):
        old = previous() | {"used": 4500 * traffic.GIB}
        result = traffic.advance(old, sample(), config())
        self.assertTrue(result["warning"])
        self.assertFalse(result["blocked"])

    def test_counter_decrease_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "reset"):
            traffic.advance(previous(), sample() | {"counter": 0}, config())

    def test_replaced_counter_is_detected_even_when_its_value_is_larger(self):
        with self.assertRaisesRegex(ValueError, "replaced"):
            traffic.advance(
                previous(), sample() | {"generation": "new", "counter": 999}, config()
            )

    def test_reboot_charges_missing_interval_and_new_interface_traffic(self):
        current = sample() | {"boot": "boot-b", "generation": "counter-b", "counter": 0}
        result = traffic.advance(previous(), current, config())
        self.assertEqual(
            result["used"], 1000 + 15 * 125_000_000 + 500 + traffic.QUEUE_MARGIN
        )

    def test_long_reboot_gap_blocks_instead_of_erasing_usage(self):
        current = sample() | {
            "boot": "boot-b",
            "time": timestamp("2026-11-12T12:00:00"),
        }
        self.assertTrue(traffic.advance(previous(), current, config())["blocked"])

    def test_clock_rollback_does_not_reset_month(self):
        with self.assertRaisesRegex(ValueError, "backwards"):
            traffic.advance(
                previous(),
                sample() | {"time": timestamp("2026-10-31T23:59:59")},
                config(),
            )

    def test_month_rollover_accounts_all_unobserved_bytes_and_clears_latch(self):
        old = previous() | {"used": 5500 * traffic.GIB, "blocked": True}
        current = sample() | {
            "time": timestamp("2026-12-01T00:00:05"),
            "counter": 10000,
        }
        result = traffic.advance(old, current, config())
        self.assertEqual(result["used"], 9900)
        self.assertEqual(result["month"], "2026-12")
        self.assertFalse(result["blocked"])

    def test_lease_cannot_extend_past_month_boundary(self):
        current = sample() | {"time": timestamp("2026-11-30T23:59:50")}
        self.assertEqual(traffic.advance(previous(), current, config())["lease"], 10)
        self.assertEqual(
            traffic.next_month(dt.datetime(2026, 12, 31, tzinfo=dt.timezone.utc)).year,
            2027,
        )

    def test_invalid_byte_counts_fail_closed(self):
        for value in (-1, 1.5, True):
            with self.subTest(value=value), self.assertRaises(ValueError):
                traffic.advance(previous(), sample() | {"counter": value}, config())

    def test_atomic_state_is_private_and_replaces_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            traffic.persist(path, previous())
            traffic.persist(path, sample())
            self.assertEqual(json.loads(path.read_text()), sample())
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertEqual([p.name for p in path.parent.iterdir()], ["state.json"])


class ConfigurationTests(unittest.TestCase):
    def test_production_relay_range_matches_guard_and_has_quota_headroom(self):
        directory = Path(__file__).parent
        guard = json.loads((directory / "traffic.example.json").read_text())
        settings = dict(
            line.split("=", 1)
            for line in (directory / "turnserver.conf").read_text().splitlines()
            if line and not line.startswith("#") and "=" in line
        )
        self.assertEqual(int(settings["min-port"]), guard["relay_min_port"])
        self.assertEqual(int(settings["max-port"]), guard["relay_max_port"])
        ports = guard["relay_max_port"] - guard["relay_min_port"] + 1
        self.assertGreaterEqual(ports, 2 * int(settings["total-quota"]))

    def test_accepts_expected_configuration(self):
        self.assertEqual(traffic.validate_config(config()), config())

    def test_rejects_injection_and_unmetered_public_networks(self):
        for changed in (
            {"interface": 'eth0"; drop'},
            {"turn_ipv4": "203.0.113.2\nflush ruleset"},
            {"unmetered_ipv4": ["0.0.0.0/0"]},
            {"unmetered_ipv4": ["8.8.8.0/24"]},
            {"rate_mbit": 0},
            {"rate_mbit": True},
            {"cutoff_gib": 4000},
            {"relay_min_port": 1000},
            {"relay_min_port": 2000, "relay_max_port": 4000},
            {"unexpected": 1},
        ):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                traffic.validate_config(config() | changed)

    def test_rule_scope_covers_both_turn_legs_and_forwarded_public_traffic(self):
        rules = traffic.rules(config(), "test-generation")
        self.assertIn("hook input priority 10", rules)
        self.assertIn("hook output priority 10", rules)
        self.assertIn("hook postrouting priority 110", rules)
        self.assertIn("tcp dport 3478", rules)
        self.assertIn("tcp sport 3478", rules)
        self.assertIn("udp sport { 3478, 49160-49259 }", rules)
        self.assertIn("ip daddr { 10.10.0.0/16 } return", rules)
        self.assertIn("flags timeout", rules)
        self.assertNotIn("flush ruleset", rules)

    def test_kernel_iproute2_schema_and_changed_shapers(self):
        # Captured from the real Ubuntu iproute2 JSON interface: class rates are
        # top-level bytes/sec, while qdisc parameters live under options.
        qdiscs = [
            {
                "kind": "htb",
                "handle": "4d0:",
                "root": True,
                "options": {"default": "0x1"},
            },
            {
                "kind": "fq_codel",
                "handle": "4d1:",
                "parent": "4d0:1",
                "options": {"memory_limit": 8388608},
            },
        ]
        classes = [
            {"class": "htb", "handle": "4d0:1", "rate": 125000000, "ceil": 125000000}
        ]
        for changed, filters, expected in (
            (classes, [], True),
            (
                classes
                + [{"class": "fq_codel", "handle": "4d1:21f", "parent": "4d1:"}],
                [],
                True,
            ),
            (classes, [{"kind": "u32"}], False),
            ([classes[0] | {"ceil": 250000000}], [], False),
        ):
            responses = [
                types.SimpleNamespace(stdout=json.dumps(x), returncode=0)
                for x in (qdiscs, changed, filters)
            ]
            with patch("subprocess.run", side_effect=responses):
                self.assertEqual(traffic.shape_valid(config()), expected)


if __name__ == "__main__":
    unittest.main()
