#!/usr/bin/env python3
"""Run as root on Linux: isolated kernel tests, no changes to host networking.

Needs python3, iproute2, nftables, and a synchronized host clock. Uses three
short-lived network namespaces and about 8 MiB of entirely local test traffic.
"""

import json
import os
import select
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

SCRIPT = Path(__file__).with_name("traffic.py").resolve()
SERVER = r"""
import socket, socketserver, threading
class TCP(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            for line in self.rfile:
                if line == b"bulk\n":
                    self.wfile.write(bytes(8 * 1024 * 1024))
                    return
                self.wfile.write(line)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError): pass
class UDP(socketserver.BaseRequestHandler):
    def handle(self): self.request[1].sendto(self.request[0], self.client_address)
servers=[]
for cls, handler, ports in [(socketserver.ThreadingTCPServer,TCP,[3478,8080]),(socketserver.ThreadingUDPServer,UDP,[3478,49160,8080])]:
    cls.allow_reuse_address=True
    cls.daemon_threads=True
    for port in ports:
        server=cls(('0.0.0.0',port),handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        servers.append(server)
print('ready',flush=True)
threading.Event().wait()
"""
CLIENT = r"""
import socket, sys
s=socket.create_connection(('203.0.113.2',3478),timeout=1)
s.settimeout(.5)
print('ready',flush=True)
for line in sys.stdin:
    try:
        s.sendall(b'ping\n')
        print('ok' if s.recv(5)==b'ping\n' else 'blocked',flush=True)
    except (TimeoutError, OSError): print('blocked',flush=True)
"""


def run(*args, data=None, check=True):
    result = subprocess.run(
        args, input=data, text=True, capture_output=True, timeout=30
    )
    if check and result.returncode:
        raise RuntimeError(f"{args}: {result.stderr}")
    return result


def response(process):
    if not select.select([process.stdout], [], [], 5)[0]:
        raise RuntimeError("Fixture response timed out")
    return process.stdout.readline().strip()


def main():
    if os.geteuid() != 0:
        raise SystemExit("Run as root on Linux")
    token = uuid.uuid4().hex[:8]
    guarded, peer, backend = [f"mochi-{token}-{n}" for n in ("guard", "peer", "web")]
    created = []
    processes = []
    with tempfile.TemporaryDirectory(prefix="mochi-traffic-smoke-") as directory:
        directory = Path(directory)
        config = {
            "interface": "test0",
            "turn_ipv4": "203.0.113.2",
            "unmetered_ipv4": ["10.10.0.0/16"],
            "relay_min_port": 49160,
            "relay_max_port": 49259,
            "rate_mbit": 10,
            "warning_gib": 1,
            "cutoff_gib": 2,
        }
        path = directory / "config.json"
        path.write_text(json.dumps(config))
        state = directory / "state"

        def ns(name, *args, **kwargs):
            return run("ip", "netns", "exec", name, *args, **kwargs)

        def control(action, *args, check=True):
            return ns(
                guarded,
                sys.executable,
                str(SCRIPT),
                action,
                "--config",
                str(path),
                "--state-dir",
                str(state),
                "--ready",
                str(directory / "ready"),
                *args,
                check=check,
            )

        def counter():
            data = json.loads(
                ns(
                    guarded,
                    "nft",
                    "-j",
                    "list",
                    "counter",
                    "inet",
                    "mochi_traffic",
                    "public_out",
                ).stdout
            )
            return next(
                item["counter"]["bytes"]
                for item in data["nftables"]
                if "counter" in item
            )

        def udp(port, address="203.0.113.2", expected=True):
            code = f"""import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.settimeout(.4)
s.sendto(b'probe',('{address}',{port}))
try: assert s.recv(100)==b'probe'
except TimeoutError: raise SystemExit(2)
"""
            result = ns(peer, sys.executable, "-c", code, check=False)
            assert result.returncode == (0 if expected else 2), result.stderr

        try:
            for name in (guarded, peer, backend):
                run("ip", "netns", "add", name)
                created.append(name)
                ns(name, "ip", "link", "set", "lo", "up")
            ns(
                guarded,
                "ip",
                "link",
                "add",
                "test0",
                "type",
                "veth",
                "peer",
                "name",
                "peer0",
            )
            ns(guarded, "ip", "link", "set", "peer0", "netns", peer)
            for name, device, addresses in (
                (guarded, "test0", ["203.0.113.2/24", "10.10.0.2/16"]),
                (peer, "peer0", ["203.0.113.1/24", "10.10.0.1/16"]),
            ):
                for address in addresses:
                    ns(name, "ip", "addr", "add", address, "dev", device)
                ns(name, "ip", "link", "set", device, "up")
            # Simulate Docker-forwarded HTTPS responses, including source NAT.
            ns(
                guarded,
                "ip",
                "link",
                "add",
                "web0",
                "type",
                "veth",
                "peer",
                "name",
                "backend0",
            )
            ns(guarded, "ip", "link", "set", "backend0", "netns", backend)
            for name, device, address in (
                (guarded, "web0", "192.0.2.1/24"),
                (backend, "backend0", "192.0.2.2/24"),
            ):
                ns(name, "ip", "addr", "add", address, "dev", device)
                ns(name, "ip", "link", "set", device, "up")
            ns(backend, "ip", "route", "add", "default", "via", "192.0.2.1")
            ns(guarded, "sysctl", "-w", "net.ipv4.ip_forward=1")
            ns(
                guarded,
                "nft",
                "-f",
                "-",
                data="""table ip fixture_nat {
chain pre { type nat hook prerouting priority -100; iifname "test0" tcp dport 8081 dnat to 192.0.2.2:8080; }
chain post { type nat hook postrouting priority 100; oifname "test0" masquerade; }
}""",
            )
            for name in (guarded, backend):
                process = subprocess.Popen(
                    ["ip", "netns", "exec", name, sys.executable, "-u", "-c", SERVER],
                    stdout=subprocess.PIPE,
                    text=True,
                )
                processes.append(process)
                assert response(process) == "ready"
            control("setup")
            udp(3478, expected=False)
            udp(49160, expected=False)
            control("init", "--used-gib", "0")
            udp(3478)
            udp(49160)
            before = counter()
            udp(8080, "10.10.0.2")
            assert counter() == before, "Private traffic was charged"
            udp(8080)
            assert counter() > before, "Public traffic was not charged"
            before = counter()
            ns(
                peer,
                sys.executable,
                "-c",
                "import socket; s=socket.create_connection(('203.0.113.2',8081)); s.sendall(b'web\\n'); assert s.recv(4)==b'web\\n'",
            )
            assert counter() > before, "Forwarded/SNAT traffic was not charged"
            print(
                "PASS: closed-by-default gate; public and forwarded accounting; private exclusion",
                flush=True,
            )

            client = subprocess.Popen(
                ["ip", "netns", "exec", peer, sys.executable, "-u", "-c", CLIENT],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                text=True,
            )
            processes.append(client)
            assert response(client) == "ready"
            client.stdin.write("probe\n")
            client.stdin.flush()
            assert response(client) == "ok"
            ns(guarded, "nft", "flush", "set", "inet", "mochi_traffic", "enabled")
            client.stdin.write("probe\n")
            client.stdin.flush()
            assert response(client) == "blocked", (
                "Established TCP bypassed the closed gate"
            )
            udp(3478, expected=False)
            udp(49160, expected=False)
            udp(8080)  # Non-TURN traffic remains available.
            control("tick")
            # Actual kernel expiry test, not waiting for a background task.
            ns(
                guarded,
                "nft",
                "-f",
                "-",
                data="flush set inet mochi_traffic enabled\nadd element inet mochi_traffic enabled { 203.0.113.2 timeout 1s }",
            )
            time.sleep(1.1)
            udp(3478, expected=False)
            print(
                "PASS: established TCP/UDP cutoff, unaffected web traffic, automatic lease expiry",
                flush=True,
            )

            control("tick")
            result = ns(
                peer,
                sys.executable,
                "-c",
                r"""import socket,time
s=socket.create_connection(('203.0.113.2',8080),timeout=20)
start=time.monotonic(); s.sendall(b'bulk\n'); count=0
while data:=s.recv(65536): count+=len(data)
assert count==8*1024*1024
elapsed=time.monotonic()-start
assert elapsed>4.5, f'Shaper bypassed: {elapsed}'
print(f'PASS: 10 Mbps test shaper delivered 8 MiB in {elapsed:.2f}s')
""",
            )
            print(result.stdout.strip(), flush=True)
            control("reconcile", "--used-gib", "2")
            udp(3478, expected=False)
            control("setup")  # Setup cannot erase the cutoff or accumulated counter.
            control("tick")
            udp(3478, expected=False)
            control("reconcile", "--used-gib", "0")
            snapshot = state / "state.json"
            snapshot.write_text("corrupt")
            assert control("tick", check=False).returncode != 0
            udp(3478, expected=False)
            print(
                "PASS: budget cutoff survives setup; corrupt state closes the gate",
                flush=True,
            )
        finally:
            for process in reversed(processes):
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            for name in reversed(created):
                run("ip", "netns", "delete", name, check=False)


if __name__ == "__main__":
    main()
