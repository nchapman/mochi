# Deploy with Docker Compose

The included stack runs **Caddy + Mochi + coturn**, with no Cloudflare or other tunnel. It targets a **Linux VPS with a reachable public IPv4 address**. Docker Desktop/VM networking is useful for local checks, but is not the production network topology described here.

```text
Browser ── HTTPS/WSS :443 ── Caddy ── private network ── Mochi :3000
Browser ── encrypted WebRTC ── other browser
                         or ── coturn ── other browser
```

Caddy manages HTTPS certificates for the website. Coturn is a separate public service; it does not run behind Caddy. File contents remain DTLS-encrypted even when relayed. There is no file storage volume.

## 1. Prepare the host and DNS

Install Docker Engine with the Compose plugin, Git, OpenSSL, Python 3.10+, iproute2 (`tc`), nftables, and systemd. Clone the repository on the host. Use a current Compose version that supports `depends_on: condition: service_healthy` and `docker compose up --wait`.

Create DNS **A records** for both names, pointing to the VPS's public IPv4:

- `drop.example.com` — the website.
- `turn.example.com` — STUN/TURN.

Use ordinary DNS records, with no CDN proxy. Do not publish AAAA records for this IPv4-only starter configuration. The host needs outbound DNS, HTTPS for Caddy's certificate issuance/renewal, and UDP to WebRTC peers. Keep the host clock synchronized.

Allow these **inbound** ports in both the provider firewall and host firewall:

| Ports            | Service                                       |
| ---------------- | --------------------------------------------- |
| TCP 80           | Caddy HTTP redirects and ACME HTTP challenges |
| TCP 443          | Caddy HTTPS/WSS and ACME TLS challenges       |
| UDP and TCP 3478 | Coturn STUN/TURN                              |
| UDP 49160–53255  | Coturn relay allocations                      |

Also retain your own restricted SSH/management access. **Do not expose port 3000 or Caddy's admin port 2019.** Docker-published ports can bypass some host-firewall frontends; verify the actual rules and use provider firewalls too.

Coturn uses Linux **host networking** to avoid Docker NAT and relay-to-relay hairpin surprises. It binds only the configured IPv4, not every host interface. The relay port range is in `deploy/turnserver.conf`; changing it also requires updating your firewall/NAT.

If the host is behind 1:1 NAT, forward every listed port without changing its number, set `TURN_RELAY_IP` to the host's actual local IPv4, and ensure the network supports reaching the public relay address from the host itself. A shared/CGNAT connection without inbound forwarding is not supported by this recipe.

## 2. Configure the stack

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
```

Edit `.env` and fill in:

```dotenv
MOCHI_DOMAIN=drop.example.com
TURN_DOMAIN=turn.example.com
TURN_PUBLIC_IP=YOUR_PUBLIC_IPV4
# Empty when TURN_PUBLIC_IP is directly assigned to the host interface.
TURN_RELAY_IP=
ACME_EMAIL=you@example.com
TURN_SECRET=PASTE_THE_64_HEX_CHARACTERS_HERE
```

Use bare hostnames, with no scheme, path, or port. `TURN_PUBLIC_IP` must actually reach the host; it does not configure routing or NAT. The coturn entrypoint rejects malformed IPv4 values and requires a 64-character hexadecimal secret. Mochi and coturn receive the same secret automatically.

`.env` is Git-ignored and excluded from the Docker build context. Treat it as a secret: do not share expanded `docker compose config` output or container inspection output, which can include environment values. Docker/root administrators can access container secrets. Coturn's entrypoint writes its secret-bearing config to a private file in tmpfs, not into the image or process command line.

The stack uses `172.30.90.0/24` as its internal backend subnet, with Caddy at `.2` and Mochi at `.3`. If that overlaps an existing Docker/VPN/LAN subnet, change the subnet, both static IPs, and `MOCHI_TRUSTED_PROXY` together in `compose.yaml`. Never broadly trust every private address as a proxy.

## 3. Install the host traffic controls

The unreserved coturn bandwidth profile **requires these Linux host controls**. Keep the deployment at `/opt/mochi` (the supplied systemd units use that path). This is intended for a dedicated host; do not install the Docker dependency on a shared Docker host without reviewing its effect on other services.

The policy is:

- **10,000,000 bytes/sec per TURN allocation** (10 MB/s), input/output separately.
- **1 Gbps aggregate egress on the configured host interface**, using HTB plus an 8 MiB `fq_codel` queue. This includes website/SSH and private traffic using that interface; other interfaces are untouched. Fairness is per network flow, not per person.
- A public-egress accounting warning at **4,500 GiB**, and a conservative TURN cutoff near **5,500 GiB**, with headroom reserved for the next lease and queued traffic.
- A kernel gate for public UDP/TCP 3478 and UDP relay ports. It is closed by default, and an accounting job renews a short lease every 15 seconds. If accounting, persistence, clock synchronization, or shaping verification fails, TURN closes immediately when possible, otherwise when its lease expires (at most 60 seconds).

Install the files, then edit the configuration **before starting the services**:

```sh
cd /opt/mochi
install -m 600 deploy/traffic.example.json /etc/mochi-traffic.json
# Edit /etc/mochi-traffic.json now. Do not leave the placeholder IPv4 address.
install -m 644 deploy/mochi-traffic*.service deploy/mochi-traffic.timer /etc/systemd/system/
mkdir -p /etc/systemd/system/docker.service.d
install -m 644 deploy/docker-traffic.conf /etc/systemd/system/docker.service.d/mochi-traffic.conf
systemctl daemon-reload
systemctl enable --now mochi-traffic-setup.service
```

Set `interface` to the public-facing interface and `turn_ipv4` to coturn's **local listening IPv4** (`TURN_RELAY_IP`, or `TURN_PUBLIC_IP` when directly assigned). Verify `unmetered_ipv4` against your actual provider-private routes; do not blindly copy the example subnet. Only verified private/link-local destinations are excluded. Public IPv6 egress is counted too, although this coturn profile listens only on IPv4. Keep the relay port range synchronized with `deploy/turnserver.conf` and the firewall.

Setup refuses to replace a custom qdisc. It owns only its `mochi_traffic` nftables table and its `4d0:` HTB / `4d1:` fair-queue hierarchy. It never flushes the host firewall. The Docker systemd dependency prevents containers from auto-starting before the closed guard is installed; an invalid boot setup can therefore prevent the whole Docker stack from starting. After successful setup, accounting failures gate TURN without stopping the website or SSH.

Initialize accounting with a **conservative current-month usage baseline**, including usage before installing the meter. Prefer the provider's usage report, allowing for reporting lag. On a genuinely new host that has never rebooted, rounding its interface TX total upward can conservatively cover prior host traffic; it cannot account for other resources in a pooled allowance.

```sh
# Replace N with an integer number of GiB already used; do not assume zero.
python3 deploy/traffic.py init --used-gib N
systemctl enable --now mochi-traffic.timer
python3 deploy/traffic.py status
```

The state is atomically persisted under `/var/lib/mochi-traffic`, independently of Docker and its volumes. Do not delete it, reset the owned counter, change the owned firewall rules out of band, or run `nft flush ruleset`. Such changes invalidate accounting (and removing the table also removes its protection).

### Budget semantics and recovery

This is a **local operational guard, not a guaranteed DigitalOcean spending cap**. At $0.01/GiB with a full 1,000 GiB included allowance, 5,500 GiB corresponds to roughly $45 in overage. Allowance proration, team pooling, taxes, provider accounting differences, other resources, and continued non-TURN traffic can change the actual bill. Warnings go to the systemd journal, not automatically to email; configure DigitalOcean billing alerts separately.

The meter counts public host traffic **and Docker-forwarded responses after source NAT**, not file payload sizes. Drops later in the network stack can cause conservative overcounting. Private traffic over the configured interface is excluded only by the verified destination prefixes; traffic on other interfaces is not counted. Keep this assumption valid if you change routing.

Cutoff blocks **existing relay traffic**, not just new credentials. It also blocks STUN on the shared public 3478 listener: existing direct transfers remain independent, but new direct connections may become less reliable. The website and SSH remain reachable. Closing the gate can interrupt active relayed transfers.

Months roll over in UTC. The short ambiguous interval across midnight is charged to the new month, and leases are bounded by the month boundary. A reboot conservatively charges the entire missing accounting interval at the configured aggregate rate, plus new-boot interface traffic. This can overcount downtime substantially; a long gap may leave TURN blocked. Counter replacement, corrupt state, or a backwards clock requires investigation rather than silently granting a fresh budget.

After reviewing real current-month usage, an operator can explicitly reconcile:

```sh
python3 /opt/mochi/deploy/traffic.py reconcile --used-gib N
```

This can clear a cutoff, so it must never be an automatic response to an accounting error. Merely restarting containers or services does not clear a cutoff. Do not stop/restart the setup service casually: Docker requires it. Routine updates should leave the guard running.

Useful checks:

```sh
python3 /opt/mochi/deploy/traffic.py status
systemctl status mochi-traffic.timer mochi-traffic.service
journalctl -u mochi-traffic.service --since today
tc -s qdisc show dev eth0
tc -s class show dev eth0
nft list table inet mochi_traffic
```

The Python accounting tests run in `npm run check` / `npm run test:traffic`. For isolated Linux kernel verification, run `python3 deploy/traffic-smoke.py` as root. It creates and removes its own network namespaces; it does not change the host's real interfaces or firewall. It tests aggregate shaping, accounting, private exclusions, established-connection cutoff, lease expiry, and accounting failures.

## 4. Build and start

```sh
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
docker compose logs --tail=100 caddy mochi coturn
```

The multi-stage `Dockerfile` builds the frontend with Node, then embeds it in the Rust executable. The runtime contains no Node process, source tree, or build tools; Mochi runs as an unprivileged user with a read-only filesystem. The stack limits container memory/process counts and rotates Docker logs. Caddy persists certificate/account data in named volumes.

Open `https://drop.example.com`. Caddy obtains a publicly trusted certificate once DNS and inbound ports are correct. `up --wait` checks app/relay readiness, **not** successful public certificate issuance, firewall reachability, or NAT traversal; inspect Caddy's logs and test from outside the host.

Caddy overwrites incoming `X-Forwarded-For` with the actual TCP client address. Mochi trusts only Caddy's fixed backend IP, preserving per-client admission limits without accepting visitor-supplied identities. Mochi has no published host port and no outbound network on its internal-only backend network.

## 5. Verify from real networks

- Open the app on two devices on different networks, pair, transfer, and save files.
- Check both direct and relayed routes. A successful direct transfer does not prove coturn works.
- Test forced relay with a WebRTC diagnostic client using fresh Mochi-issued credentials; those credentials are bearer secrets and should not be pasted into third-party sites.
- Confirm UDP and TCP relay paths work and that private/metadata destinations cannot be reached.
- Confirm unexpected host ports are closed and the public site does not honor forged forwarding headers.

The repository's browser suite independently tests UDP/TCP relay with a local coturn fixture (`mise run e2e`). It cannot establish your public DNS, certificate, firewall, NAT, or phone-lifecycle behavior.

### TCP is not TLS

This starter advertises `turn:` over UDP and TCP on 3478. It deliberately **does not advertise `turns:` or open 5349**. Caddy's website certificate does not automatically provide TURN TLS, and vanilla Caddy's HTTP proxy cannot carry TURN TCP traffic. Some restrictive networks will still fail.

To add TURN-over-TLS later, provision and renew a certificate/key for coturn, configure coturn's TLS listener, remove its `no-tls` setting, publish/allow that listener, and add the corresponding `turns:` URL to Mochi. Sharing public port 443 with Caddy requires a different IP or a deliberately designed layer-4 routing setup; do not point a `turns:` URL at the website listener.

## Limits and abuse controls

`deploy/turnserver.conf` starts with:

- 4 allocations per issued username, 1,024 allocations globally, with 4,096 UDP relay ports (49160–53255). Browsers may allocate both UDP and TCP candidate paths, so these are not user/drop counts.
- `max-bps=10000000`: 10 MB/s per allocation; input and output are accounted separately.
- `bps-capacity=0`: no aggregate per-allocation bandwidth reservations. The mandatory Linux host shaper, accounting, and expiring budget gate provide the aggregate controls instead.
- Denials for private, loopback, link-local/metadata, reserved, multicast, and IPv6 peer destinations. Only IPv4 relay sockets are configured.
- No coturn admin CLI, anonymous relay authentication, TLS/DTLS listener, or RFC 6062 TCP relay endpoints. TCP **client connections** for WebRTC remain supported.

These are configured ceilings, not demonstrated simultaneous-user capacity. Browser candidate gathering can consume multiple allocations per device, and the current host still needs sustained load testing before claiming thousand-user capacity. Tune quotas and rates to your host and expected traffic. A paired browser gets a unique, 15-minute credential, not an authenticated user account. Someone can pair repeatedly to get more credentials; global limits and provider-level traffic controls still matter. These rates are **not monthly byte quotas**, and the app's 100 MB relay-drop limit is not a server bandwidth cap.

Destination filtering is defense in depth, not network isolation. Publicly addressed services may still be sensitive, and coturn intentionally permits public peer destinations. Apply appropriate host/provider egress rules, protect metadata endpoints, and keep the host dedicated where practical. Do not enable loopback peers or add broad allowlist exceptions in production. Host networking means coturn shares the host network namespace with only `NET_BIND_SERVICE` retained (required by the upstream binary's file capability).

Caddy here supplies TLS and reverse proxying—not a CDN/WAF or volumetric DDoS shield. Mochi retains its HTTP, WebSocket, connection, and pairing limits. Use a provider with network-level protections and monitor traffic/egress costs.

## Search metadata on other domains

The shipped canonical URL, sharing metadata, robots sitemap URL, and sitemap identify `https://hellomochi.org/`. For an independently indexed deployment on another domain, update `web/index.html`, `web/public/robots.txt`, and `web/public/sitemap.xml` before building. See [search positioning](seo.md) for the keyword strategy and measurement plan.

## Updates, shutdown, and secrets

```sh
git pull
docker compose pull caddy coturn
docker compose build --pull mochi
docker compose up -d --wait
```

Image versions and build toolchains are explicit in `compose.yaml` and `Dockerfile`. Review and update them for security fixes; pulling an exact version tag does not upgrade to a newer release. Keep Dockerfile Node/Rust versions aligned with `mise.toml`.

Save pending downloads before deploying or stopping the stack: restarts can disconnect signaling or active relays. Stop with `docker compose down`. Do **not** add `-v` during routine updates: it deletes Caddy's certificate/account volumes and can cause unnecessary certificate issuance/rate limits.

To rotate the shared secret, update `.env`, then recreate both services:

```sh
docker compose up -d --force-recreate mochi coturn
```

Treat rotation/restarts as disruptive to in-flight drops. Credential expiry alone is not immediate revocation of existing allocations. Back up `.env` securely and preserve Caddy's volumes.

## App image without Compose

```sh
docker build -t mochi:local .
docker run --rm -p 127.0.0.1:3000:3000 mochi:local
```

This runs direct-only Mochi on localhost, with its default STUN discovery. Supply the documented `MOCHI_*` environment variables for another reverse proxy or external TURN deployment. The image contains a `/healthz` health check. HTTPS is still required outside localhost.
