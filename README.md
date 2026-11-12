# Mochi

A little file drop. A Rust server, an embedded React app, and a direct WebRTC connection between two devices.

- Cute device names from 4,096 combinations, remembered in this browser, with a subtle shuffle button.
- A 10-character, single-use pairing code, or scan a QR to connect automatically. No accounts or file uploads.
- A clear two-device connection view with name-derived mochi avatars: soft colors, expressions, and tiny sprouts or sparkles. Each name looks the same on both screens.
- Soft light and dark themes that follow your device's appearance, including live changes without interrupting a drop.
- Select or drop up to 20 files as a stack. Review, **Receive files**, then save individually or **Download all (.zip)**.
- Receiving never starts a download automatically; the file list and total size make each step explicit.
- Encrypted, reliable, ordered WebRTC data channels with progress, backpressure, cancellation, and receiver consent.
- Direct connections preferred; optional external TURN (such as coturn) for networks that need a relay.
- React + TypeScript + Vite, compiled into the Rust binary. No Node process or separate static files needed in production.

## Get started

Install [mise](https://mise.jdx.dev/), then:

```sh
mise trust
mise install
mise run setup
mise run dev
```

Open **http://127.0.0.1:5173** in two tabs or browser profiles. The dev task builds the initial embedded assets, starts Rust on port 3000, and starts Vite with hot reload on port 5173. Rust changes require restarting the task. Ctrl-C stops both processes.

`mise.toml` pins Node and Rust. npm and Cargo lockfiles pin package dependencies.

### Build a single executable

```sh
mise run build
mise run start
# Or copy target/release/mochi to a compatible machine and run it there.
```

Open **http://127.0.0.1:3000**. The binary embeds all frontend assets, even in debug builds. Always run `npm run build` before a standalone `cargo build`, `cargo run`, or `cargo test`; `mise run build`, `check`, `dev`, and `e2e` do this for you.

### Deploy with Docker Compose

The repository includes a multi-stage `Dockerfile` and a **Caddy + Mochi + coturn** Compose stack for a public IPv4 Linux VPS. Caddy provides automatic HTTPS, Mochi stays on a private network, and coturn handles relay traffic separately. No Cloudflare or tunnel is required.

Follow **[the deployment guide](docs/deployment.md)** for DNS, `.env`, firewall rules, secret generation, and startup. The initial stack supports TURN over UDP/TCP, not TURN-over-TLS; Caddy's website HTTPS does not provide TURN TLS.

### Use two actual devices

Browsers require a **secure context** for this app: HTTPS, except on localhost. Plain HTTP to a LAN IP is not supported. Put Mochi behind an HTTPS reverse proxy (Caddy, for example):

```sh
./target/release/mochi \
  --bind 127.0.0.1:3000 \
  --origin https://drop.example.com \
  --trusted-proxy 127.0.0.1
```

```caddyfile
drop.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Open the HTTPS URL on both devices. Enter either device's code on the other, or expand **Or scan to connect** and scan it with your phone's camera. The QR uses the current app address with a `#join=…` fragment, connects automatically, and is removed from the receiving browser's URL/history entry. The code never enters the HTTP URL or a QR-generation service; QR images are generated locally. The QR shares the manual code's expiry and single-use behavior. A localhost URL will not work from another device, so use the shared HTTPS address.

Your name is remembered locally in this browser for this site address. Its mochi appearance is derived locally from the name, with no image service or extra device identifier; these decorative looks can repeat and are not identity verification. The small refresh icon beside your name chooses a different one, without changing your pairing code or interrupting a transfer. Your connected peer sees the new name immediately; other open tabs pick it up on their next refresh or new drop. If browser storage is blocked, the name lasts for this visit instead. Private browsing, cleared site data, a different browser, or a different site address can give you a new name.

Once connected, both names and avatars appear together with a **Connected** status. Either device can send files. **Choose files** (or drop them onto the page) sends a stack for the other device to review. **Receive files** starts the transfer; the receiver then saves individual files or downloads one ZIP. Keep both pages open and awake until the receiver has saved their downloads. For local HTTPS, both devices must trust the certificate.

`--origin` is the exact browser origin, with no trailing slash. Without it, the server requires the WebSocket Origin authority to match Host. `--trusted-proxy` opts exact TCP-peer IPs into `X-Forwarded-For` processing (repeat the flag or comma-separate IPs). Configure your proxy to set/append the real client address. Mochi walks the chain right-to-left and stops at the first untrusted hop; missing/malformed forwarding headers from a trusted proxy are rejected. Never trust a public/shared IP indiscriminately. Without this setting, forwarding headers are ignored and users behind a proxy share its admission/connection/guess limits. Supply forwarding headers for ordinary HTTP requests as well as WebSocket upgrades. `/healthz` is the exception: it uses the TCP peer address and needs no forwarding header for local readiness probes. Keep edge rate limiting for a larger deployment.

## Stats for nerds

Open **Stats for nerds** in the footer to inspect this browser's WebRTC connection: the selected route, latency, transport traffic/rates, ICE candidates and pair states, and a short connection timeline. Full addresses and ports are shown when the browser exposes them. **Copy diagnostics** copies the same structured report; a manual copy field is available if clipboard access fails.

Diagnostics stay in tab memory—no telemetry, uploads, or persistent storage. They start at pairing, update every two seconds, and remain available after disconnect/reset until another pairing or page reload. Histories are bounded (128 candidates, 256 pairs, 100 events). Reports exclude raw SDP and authentication credentials, not network addresses. Browser support varies; missing stats are not proof that a route failed. Compare reports from both devices when investigating an unexpected relay. Traffic counters describe the selected ICE pair, not file progress, and rates reset when that pair changes.

## Optional external TURN

Direct WebRTC does not work across every NAT/firewall. Mochi can advertise an external TURN service, such as [coturn](https://github.com/coturn/coturn), and issue temporary credentials after pairing. **Mochi does not run a STUN/TURN listener, allocate relay ports, or forward file traffic.** Without TURN configuration, it offers direct connections only, with the configured STUN service for discovery.

Configure one or more browser-reachable TURN URLs and the shared secret used by your TURN server:

```sh
export MOCHI_TURN_URL='turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp'
# Load this securely from your deployment's secret store; use the same value in coturn.
export MOCHI_TURN_SECRET='REPLACE_WITH_A_STRONG_RANDOM_SECRET'
./target/release/mochi \
  --origin https://drop.example.com \
  --trusted-proxy 127.0.0.1
```

`--turn-url` can also be repeated or comma-separated. `--turn-secret` is supported, but prefer the environment to avoid exposing the secret in command-line arguments. All configured URLs must accept the same shared secret. Mochi supports only TURN REST-style shared-secret authentication, not static usernames/passwords. An incomplete configuration or malformed TURN URL fails startup; unset both variables to disable TURN.

For coturn, the corresponding **authentication fragment** is:

```ini
realm=turn.example.com
use-auth-secret
static-auth-secret=REPLACE_WITH_THE_SAME_SECRET
```

This is not a complete production coturn configuration. Configure its listening/relay addresses, public-IP mapping if behind NAT, relay-port range, and TLS certificate/key separately. Use `turn:` for UDP or TCP and `turns:` for TLS-over-TCP. TCP/TLS can help on networks that block UDP; they are not a guarantee of connectivity. A normal HTTP reverse proxy does not proxy TURN. Open only the TURN listener and relay ports you configure on the **external TURN host**, not on Mochi's HTTP backend. To use coturn for STUN discovery too, set `MOCHI_STUN_URL=stun:turn.example.com:3478`.

Mochi issues a distinct timestamped username and Base64 HMAC-SHA1 password to each paired browser, valid for new allocations for **15 minutes** with coturn. The shared secret is never sent to browsers. Keep both servers' clocks synchronized, and protect/rotate the shared secret in both deployments. Credential expiry is not immediate revocation of an existing allocation: allocated sessions may continue refreshing, and disconnecting Mochi signaling is not a TURN revocation mechanism. The UI reports direct versus relayed connections; file contents remain encrypted by WebRTC either way.

**Public deployment:** Anyone able to open two Mochi sessions can pair and obtain temporary credentials. Pairing is not an authenticated user account. Configure allocation quotas, bandwidth limits, logging, destination restrictions, and network isolation on coturn and its host. Deny access to loopback/private/link-local/metadata and other sensitive destinations, including IPv6, while preserving the legitimate relay-to-relay paths your deployment needs. Use coturn's `user-quota`, `total-quota`, `max-bps`, and `bps-capacity` as appropriate; quotas per issued username do not limit a person who repeatedly pairs. Keep host/provider traffic-budget controls too. Mochi's HTTP limits and browser drop-size limits do not enforce TURN bandwidth quotas.

**Migrating from embedded TURN:** Remove `--turn-public-ip`, `--turn-port`, `--turn-min-port`, `--turn-max-port`, `--turn-allow-private-peers`, and `MOCHI_TURN_PUBLIC_IP`. Deploy the relay separately and supply its URLs and shared secret instead. The former embedded relay's packet filtering, admission budgets, and TURN log cap are gone; configure those protections on the external service.

## Security and privacy model

- Codes contain **50 random bits**: ten characters from a 32-character, non-ambiguous alphabet. Separators and case are ignored. They expire after 10 minutes and both codes are consumed atomically when paired.
- Treat a code as a temporary bearer secret. Share it privately. Device names are friendly labels, not verified identities. A remembered name is not a trusted device: duplicates and deliberate copying are possible. Recognizable names can link visits, so use the shuffle icon if you prefer a fresh label. Renaming does not renew codes, reset guess limits, or grant access.
- A device can only signal its paired partner. The receiver must explicitly accept the offered stack before any file bytes are sent. Acceptance is all-or-nothing; individual files can be saved separately after receipt.
- Guessing is limited to 10 attempts per IP per minute, across reconnects. At most 32 live sessions per IP and 2,048 total WebSocket connections; bounded signaling queues, frame sizes, message rates, heartbeat deadlines, and code expiry protect server resources. The WebSocket cap does not bound other TCP/HTTP connections.
- File content travels over DTLS-encrypted WebRTC, never through the HTTP/WebSocket service. TURN forwards encrypted packets when needed. The signaling server is trusted to deliver the app and exchange the correct peer fingerprints; there is no independent verification against a malicious server.
- The server does not persist files, pairing codes, or device identities. Pairing/session state lives in RAM. The browser stores only its cosmetic name in local storage, not a permanent device ID or pairing secret. Network addresses and signaling metadata are visible to the server. A peer can learn network addresses through ICE.
- Google's public STUN service is configured by default and learns the client's network address. Set `MOCHI_STUN_URL` to your own STUN URL, or to an empty string to disable it. There are no external fonts, analytics, or frontend CDN requests.
- Received content is only offered as an attachment, never previewed/rendered; filenames are sanitized. Downloading a file does not make its contents safe to open.

### Abuse limits

These process-local token buckets allow short bursts and refill continuously. They are generous setup/control limits, not file-transfer bandwidth quotas:

| Surface                                               | Per source IP: sustained / burst | Global: sustained / burst |
| ----------------------------------------------------- | -------------------------------- | ------------------------- |
| HTTP, including assets, missing paths, and `/healthz` | 30/sec / 120                     | 500/sec / 2,000           |
| `/ws` handshake attempts, additionally                | 2/sec / 30                       | 50/sec / 200              |

- Rejected HTTP requests receive **429**, `Retry-After`, and `Cache-Control: no-store`. Invalid/missing trusted-proxy identity still returns 400. Origin rejection remains 403; WebSocket connection-capacity exhaustion remains 503.
- Each HTTP/handshake source table holds at most 8,192 IPs. Idle entries expire after 60 seconds. A full table rejects new identities rather than evicting active budgets; HTTP table saturation returns `Retry-After: 60` rather than the usual one second.
- Each connected WebSocket permits 150 received messages per 10-second window, including Ping/Pong control messages, then disconnects. This counts assembled messages, not individual wire continuation frames. Pairing guesses remain limited to 10/IP/minute across reconnects.
- Shared NAT users share IP budgets. Global exhaustion can affect unrelated users. `/healthz` is also limited, and forwarded health probes share their proxy's identity; avoid restart loops on transient 429 responses.
- Keep the HTTP backend private behind a reverse proxy with TCP connection limits and request/idle timeouts. Apply separate network and bandwidth controls to any external TURN service. These application limits neither stop volumetric attacks nor prevent credential holders from consuming relay bandwidth.

## Intentional first-version limits

- **Up to 20 files per drop: 250 MiB total on confirmed direct connections, 100 MiB on relayed or undetermined routes**, with one outgoing and one incoming drop at a time. The UI labels these as MB and shows the current limit. Both offering and accepting sample the selected ICE route afresh; missing, failed, or timed-out stats never authorize the higher limit. Accepted transfers can finish if the route subsequently changes. These browser limits are not server-enforced TURN bandwidth quotas.
- Received files are assembled in browser memory. ZIPs still prepare automatically for multi-file drops, including larger direct drops. Preparing a ZIP uses additional memory, so peak memory can be several times the drop size. This is not a streaming-to-disk implementation; desktop browser coverage does not establish memory reliability on every phone.
- ZIPs are prepared locally in a dedicated worker, without compression to avoid wasting time on already-compressed photos/videos. Large Blobs are read in small pieces to avoid WebKit's whole-Blob read buffering failures; the complete archive is still built in memory. No file contents are uploaded to an archive service. ZIP download names include the receiver's local date and time, such as `mochi-2026-05-31_14-32-08.zip`. Archive paths are flattened and duplicate filenames receive unique suffixes; originals remain individually downloadable.
- One completed drop is retained alongside the next offer. An offer or refusal never removes it. Save it before explicitly choosing **Receive & replace** for the next stack, or starting a new drop. Completed downloads survive a peer disconnect, but not a refresh/closed tab.
- Keep both devices on the current app version; older clients reject drops above 100 MiB. Refresh both devices after upgrading from the original single-file protocol. Old and new open tabs do not interoperate; save any pending downloads before refreshing.
- No resumable transfers, directory transfers, queued drops, background mobile transfers, automatic nearby discovery, or cross-network availability guarantee.
- Offers time out after five minutes; stalled transfers cancel after one minute. Browser suspension/locking can interrupt transfers.
- Plain HTTP/WebSocket listener; HTTPS termination is external. TURN is opt-in and hosted separately.

## Development and checks

```sh
mise run lint                   # TypeScript type checking and compiler lint rules
mise run check                  # Formatting, TS build, JS/Python tests, Rust fmt/clippy/tests
mise exec -- npx playwright install chromium webkit
# Install coturn for browser tests: brew install coturn (macOS), apt install coturn (Debian/Ubuntu).
mise run e2e                    # Real Chromium and WebKit file transfers
mise exec -- npm run format     # Format frontend/docs and Rust
mise run build                  # Release binary with embedded UI
```

Python 3.10+ is required for the host traffic-control tests included in `check`. They use only the standard library; `npm run test:traffic` runs them independently. Linux kernel smoke tests for the deployment controls are documented in [the deployment guide](docs/deployment.md).

`tsconfig.json` is the source of truth for TypeScript linting across the app, unit tests, browser tests, and tool configs. `mise run lint` (or `npm run lint`) runs the compiler without emitting files: strict type checks, unused locals/parameters, missing returns, switch fallthrough, explicit overrides, and Vite-compatible module checks. Builds run the same lint command, so `mise run check` includes it too. Prettier handles formatting separately; no additional JavaScript linting framework is needed.

The browser tests require `turnserver` (coturn) on PATH. Playwright starts and stops both Mochi on port 3100 and a separate loopback-only coturn process on UDP/TCP 3479 with relay ports 49300–49399. `tests/coturn.conf` uses public test-only credentials and permits loopback peers; never deploy it. No system coturn service is needed. Forced-relay tests independently exercise UDP and TCP URLs with Mochi-issued credentials; TLS certificate validation still needs deployment testing. They verify the actual file-picker flow, byte-for-byte multi-chunk and empty-file downloads, mixed file stacks, individual and ZIP downloads (including duplicate and Unicode filenames), route-aware size/count limits, a complete 250 MiB direct drop with individual and automatic ZIP downloads, forced relay, direct ICE, refusal, reused codes, real QR-image decoding and automatic pairing, invalid invite recovery, remembered names, live name changes, blocked browser storage, connecting/connected states, and mobile layout. WebKit coverage targets the Safari engine because this is intended for sharing with phones; desktop automation is not a substitute for testing actual iOS lifecycle restrictions. Tests use separate browser contexts, but run on one host: real cross-network NAT traversal still needs deployment testing.

### Layout

```text
src/main.rs           HTTP/static assets, WebSocket lifecycle, CLI
src/pairing.rs        In-memory pairing, limits, typed signaling
src/ice.rs            Optional external TURN URLs and temporary credentials
src/rate_limit.rs     Bounded token buckets and per-IP admission
web/src/useDrop.ts    Browser pairing and WebRTC lifecycle
web/src/connection-route.ts  Conservative ICE route classification for drop limits
web/src/transfer.ts   Stack consent, chunking, flow control, download lifecycle
web/src/TransferCard.tsx  Receive/review and individual download UI
web/src/archive.ts   Bounded ZIP creation and safe unique filenames
web/src/archive.worker.ts  Local background ZIP preparation
web/src/DownloadAll.tsx  Archive preparation and download lifecycle
web/src/protocol.ts   Transfer validation and formatting
web/src/App.tsx       Responsive React UI
web/src/*.test.ts     Protocol and transfer unit tests
tests/drop.spec.ts    Browser-to-browser integration tests
mise.toml            Toolchain pins and task entry points
```

Run `mochi --help` for all flags. `MOCHI_BIND`, `MOCHI_ORIGIN`, `MOCHI_TRUSTED_PROXY`, `MOCHI_STUN_URL`, `MOCHI_TURN_URL`, and `MOCHI_TURN_SECRET` are also accepted as environment variables.

## License

MIT.
