#!/usr/bin/env python3
"""Linux host controls for Mochi. No Docker socket or TURN secret access required."""

import argparse
import datetime as dt
import fcntl
import hashlib
import ipaddress
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

GIB = 1024**3
LEASE_SECONDS = 60
QUEUE_MARGIN = 16 * 1024**2
TABLE = "mochi_traffic"


def run(*args, data=None):
    result = subprocess.run(
        args, input=data, text=True, capture_output=True, timeout=10
    )
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed: {result.stderr.strip()}")
    return result.stdout


def validate_config(config):
    if set(config) != {
        "interface",
        "turn_ipv4",
        "unmetered_ipv4",
        "relay_min_port",
        "relay_max_port",
        "rate_mbit",
        "warning_gib",
        "cutoff_gib",
    }:
        raise ValueError("Unexpected or missing traffic configuration fields")
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,15}", config["interface"]):
        raise ValueError("Invalid network interface")
    ipaddress.IPv4Address(config["turn_ipv4"])
    if not isinstance(config["unmetered_ipv4"], list):
        raise ValueError("unmetered_ipv4 must be a list of verified private routes")
    for cidr in config["unmetered_ipv4"]:
        network = ipaddress.IPv4Network(cidr)
        if not any(
            network.subnet_of(ipaddress.IPv4Network(private))
            for private in (
                "10.0.0.0/8",
                "172.16.0.0/12",
                "192.168.0.0/16",
                "169.254.0.0/16",
            )
        ):
            raise ValueError("Only private/link-local destinations may be unmetered")
    for key in (
        "relay_min_port",
        "relay_max_port",
        "rate_mbit",
        "warning_gib",
        "cutoff_gib",
    ):
        if type(config[key]) is not int:
            raise ValueError(f"{key} must be an integer")
    if not 1024 <= config["relay_min_port"] <= config["relay_max_port"] <= 65535:
        raise ValueError("Invalid relay port range")
    if config["relay_min_port"] <= 3478 <= config["relay_max_port"]:
        raise ValueError("Relay range must not include the listener")
    if not 1 <= config["rate_mbit"] <= 10000:
        raise ValueError("Invalid aggregate rate")
    if not 0 < config["warning_gib"] < config["cutoff_gib"]:
        raise ValueError("Warning must be below cutoff")
    return config


def fingerprint(config):
    return hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()


def rules(config, generation):
    interface = json.dumps(config["interface"])
    address = config["turn_ipv4"]
    ports = f"{{ 3478, {config['relay_min_port']}-{config['relay_max_port']} }}"
    exclusions = ""
    if config["unmetered_ipv4"]:
        exclusions = "ip daddr { " + ", ".join(config["unmetered_ipv4"]) + " } return"
    return f'''table inet {TABLE} {{
  comment "{fingerprint(config)}:{generation}"
  set enabled {{ type ipv4_addr; flags timeout; }}
  counter public_out {{ }}
  chain turn_in {{ ip daddr @enabled return; drop; }}
  chain turn_out {{ ip saddr @enabled return; drop; }}
  chain incoming {{
    type filter hook input priority 10; policy accept;
    iifname {interface} ip daddr {address} tcp dport 3478 jump turn_in
    iifname {interface} ip daddr {address} udp dport {ports} jump turn_in
  }}
  chain outgoing {{
    type filter hook output priority 10; policy accept;
    oifname {interface} ip saddr {address} tcp sport 3478 jump turn_out
    oifname {interface} ip saddr {address} udp sport {ports} jump turn_out
  }}
  chain public_traffic {{
    {exclusions}
    ip6 daddr {{ ::1, fc00::/7, fe80::/10, ff00::/8 }} return
    counter name public_out
  }}
  chain accounting {{
    type filter hook postrouting priority 110; policy accept;
    oifname {interface} jump public_traffic
  }}
}}
'''


def read_counter(config):
    report = json.loads(run("nft", "-j", "list", "table", "inet", TABLE))["nftables"]
    table = next(item["table"] for item in report if "table" in item)
    comment = table.get("comment", "")
    prefix = fingerprint(config) + ":"
    if not comment.startswith(prefix) or not re.fullmatch(
        r"[0-9a-f]{32}", comment[len(prefix) :]
    ):
        raise ValueError(
            "Traffic rules do not match configuration; TURN remains closed"
        )
    counter = next(
        item["counter"]
        for item in report
        if "counter" in item and item["counter"]["name"] == "public_out"
    )
    return comment[len(prefix) :], counter["bytes"]


def close_gate():
    run("nft", "-f", "-", data=f"flush set inet {TABLE} enabled\n")


def open_gate(config, seconds):
    run(
        "nft",
        "-f",
        "-",
        data=(
            f"flush set inet {TABLE} enabled\n"
            f"add element inet {TABLE} enabled {{ {config['turn_ipv4']} timeout {seconds}s }}\n"
        ),
    )


def shape_valid(config):
    interface = config["interface"]
    qdiscs = json.loads(run("tc", "-j", "qdisc", "show", "dev", interface))
    classes = json.loads(run("tc", "-j", "class", "show", "dev", interface))
    filters = json.loads(
        run("tc", "-j", "filter", "show", "dev", interface, "parent", "4d0:")
    )
    root = next((q for q in qdiscs if q.get("root")), {})
    leaf = next((q for q in qdiscs if q.get("parent") == "4d0:1"), {})
    rate = config["rate_mbit"] * 1_000_000 // 8
    htb_classes = [entry for entry in classes if entry.get("class") == "htb"]
    # fq_codel exposes active flow buckets as dynamic pseudo-classes.
    known_classes = all(
        entry.get("class") == "htb"
        or (entry.get("class") == "fq_codel" and entry.get("parent") == "4d1:")
        for entry in classes
    )
    options = htb_classes[0] if len(htb_classes) == 1 else {}
    return (
        root.get("kind") == "htb"
        and root.get("handle") == "4d0:"
        and root.get("options", {}).get("default") in (1, "0x1")
        and len(htb_classes) == 1
        and known_classes
        and options.get("handle") == "4d0:1"
        and options.get("rate") == rate
        and options.get("ceil") == rate
        and leaf.get("kind") == "fq_codel"
        and leaf.get("handle") == "4d1:"
        and leaf.get("options", {}).get("memory_limit") == 8 * 1024**2
        and not filters
    )


def setup(config, ready):
    tables = json.loads(run("nft", "-j", "list", "tables"))["nftables"]
    exists = any(
        t.get("table", {}).get("name") == TABLE and t["table"]["family"] == "inet"
        for t in tables
    )
    if exists:
        read_counter(config)  # Never replace an unknown table or reset its counter.
        close_gate()
    else:
        run("nft", "-f", "-", data=rules(config, uuid.uuid4().hex))
    interface = config["interface"]
    if not shape_valid(config):
        qdiscs = json.loads(run("tc", "-j", "qdisc", "show", "dev", interface))
        roots = [q for q in qdiscs if q.get("root")]
        if (
            len(roots) != 1
            or roots[0].get("handle") != "0:"
            or roots[0].get("kind") not in ("pfifo_fast", "fq_codel", "noqueue")
        ):
            raise ValueError(
                "Refusing to replace an existing/custom qdisc; inspect it manually"
            )
        if json.loads(run("tc", "-j", "class", "show", "dev", interface)) or json.loads(
            run("tc", "-j", "filter", "show", "dev", interface)
        ):
            raise ValueError("Refusing to replace existing traffic classes/filters")
        rate = f"{config['rate_mbit']}mbit"
        run(
            "tc",
            "qdisc",
            "replace",
            "dev",
            interface,
            "root",
            "handle",
            "4d0:",
            "htb",
            "default",
            "1",
        )
        run(
            "tc",
            "class",
            "add",
            "dev",
            interface,
            "parent",
            "4d0:",
            "classid",
            "4d0:1",
            "htb",
            "rate",
            rate,
            "ceil",
            rate,
            "burst",
            "1mb",
            "cburst",
            "1mb",
            "quantum",
            "1514",
        )
        run(
            "tc",
            "qdisc",
            "add",
            "dev",
            interface,
            "parent",
            "4d0:1",
            "handle",
            "4d1:",
            "fq_codel",
            "memory_limit",
            "8mb",
        )
    if not shape_valid(config):
        raise ValueError("Aggregate shaper verification failed")
    ready.parent.mkdir(parents=True, exist_ok=True)
    ready.write_text(
        f"turn_ipv4={config['turn_ipv4']}\nmin-port={config['relay_min_port']}\nmax-port={config['relay_max_port']}\n"
    )
    ready.chmod(0o644)


def next_month(now):
    return now.replace(
        year=now.year + (now.month == 12),
        month=now.month % 12 + 1,
        day=1,
        hour=0,
        minute=0,
        second=0,
        microsecond=0,
    )


def advance(previous, sample, config):
    """Conservative accounting; never erase usage on a counter reset or reboot."""
    now = dt.datetime.fromtimestamp(sample["time"], dt.timezone.utc)
    month = now.strftime("%Y-%m")
    if sample["time"] < previous["time"]:
        raise ValueError("Clock moved backwards; reconcile before reopening TURN")
    for value in (sample["counter"], previous["counter"], previous["used"]):
        if type(value) is not int or value < 0:
            raise ValueError("Invalid byte accounting state")
    if previous["boot"] == sample["boot"]:
        if (
            previous["generation"] != sample["generation"]
            or sample["counter"] < previous["counter"]
        ):
            raise ValueError(
                "Counter was replaced/reset; reconcile before reopening TURN"
            )
        delta = sample["counter"] - previous["counter"]
    else:
        # Charge the entire unobserved interval at line rate, plus the new boot's
        # interface total. This deliberately overcounts downtime and private bytes.
        delta = (
            math.ceil(
                (sample["time"] - previous["time"]) * config["rate_mbit"] * 125_000
            )
            + sample["interface_tx"]
            + QUEUE_MARGIN
        )
    same_month = previous["month"] == month
    used = (previous["used"] if same_month else 0) + delta
    lease = min(LEASE_SECONDS, int((next_month(now) - now).total_seconds()))
    # Include command/scheduling allowance as well as the next lease and queue.
    reserve = config["rate_mbit"] * 125_000 * (lease + 15) + QUEUE_MARGIN
    blocked = (same_month and previous["blocked"]) or used + reserve >= config[
        "cutoff_gib"
    ] * GIB
    return {
        **sample,
        "version": 1,
        "month": month,
        "used": used,
        "blocked": bool(blocked),
        "warning": used >= config["warning_gib"] * GIB,
        "lease": 0 if blocked else lease,
    }


def persist(path, state):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".state-")
    try:
        with os.fdopen(descriptor, "w") as handle:
            json.dump(state, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def sample_now(config):
    if run("timedatectl", "show", "-p", "NTPSynchronized", "--value").strip() != "yes":
        raise ValueError("Clock is not synchronized; TURN remains closed")
    if not shape_valid(config):
        raise ValueError("Aggregate shaper changed/missing; TURN remains closed")
    generation, counter = read_counter(config)
    return {
        "time": time.time(),
        "boot": Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
        "generation": generation,
        "counter": counter,
        "interface_tx": int(
            Path(
                f"/sys/class/net/{config['interface']}/statistics/tx_bytes"
            ).read_text()
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action", choices=("setup", "init", "reconcile", "tick", "status")
    )
    parser.add_argument("--config", type=Path, default=Path("/etc/mochi-traffic.json"))
    parser.add_argument(
        "--state-dir", type=Path, default=Path("/var/lib/mochi-traffic")
    )
    parser.add_argument("--ready", type=Path, default=Path("/run/mochi-traffic/ready"))
    parser.add_argument(
        "--used-gib",
        type=int,
        help="Conservative current-month usage baseline; init/reconcile only",
    )
    args = parser.parse_args()
    os.umask(0o077)
    config = validate_config(json.loads(args.config.read_text()))
    path = args.state_dir / "state.json"
    if args.action == "status":
        print(path.read_text())
        print(run("nft", "list", "set", "inet", TABLE, "enabled"))
        return
    args.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (args.state_dir / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            if args.action == "setup":
                setup(config, args.ready)
                return
            sample = sample_now(config)
            if args.action in ("init", "reconcile"):
                if args.used_gib is None or args.used_gib < 0:
                    raise ValueError(
                        "Explicit nonnegative --used-gib baseline required"
                    )
                if args.action == "init" and path.exists():
                    raise ValueError(
                        "Existing accounting state; use reconcile only after reviewing actual usage"
                    )
                close_gate()
                previous = {
                    **sample,
                    "version": 1,
                    "month": dt.datetime.fromtimestamp(
                        sample["time"], dt.timezone.utc
                    ).strftime("%Y-%m"),
                    "used": args.used_gib * GIB,
                    "blocked": False,
                    "warning": False,
                }
            else:
                previous = json.loads(path.read_text())
                if previous["version"] != 1:
                    raise ValueError("Unsupported accounting state version")
            state = advance(previous, sample, config)
            persist(path, state)  # A failed write must never authorize another lease.
            if state["warning"] and not previous["warning"]:
                print(
                    "WARNING: monthly public egress passed the warning threshold",
                    flush=True,
                )
            if state["blocked"]:
                close_gate()
                if not previous["blocked"]:
                    print(
                        "CUTOFF: monthly relay budget reached; TURN blocked", flush=True
                    )
            else:
                remaining = state["lease"] - math.ceil(
                    max(0, time.time() - sample["time"])
                )
                if remaining > 0:
                    open_gate(config, remaining)
                else:
                    close_gate()
        except Exception:
            try:
                close_gate()
            except Exception:
                pass  # An existing lease still expires if netlink is unavailable.
            raise


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print(f"Mochi traffic control failed: {error}", file=sys.stderr)
        sys.exit(1)
