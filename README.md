# Mochi

A little file drop. A Rust server, an embedded React app, and a direct WebRTC connection between two devices.

- Cute device names from 4,096 combinations, remembered in this browser, with a subtle shuffle button.
- A 10-character, single-use pairing code, or scan a QR to connect automatically. No accounts or file uploads.
- A clear two-device connection view with name-derived mochi avatars: soft colors, expressions, and tiny sprouts or sparkles. Each name looks the same on both screens.
- Soft light and dark themes that follow your device's appearance, including live changes without interrupting a drop.
- Select or drop up to 20 files as a stack. Review, **Receive files**, then save individually or **Download all (.zip)**.
- Receiving never starts a download automatically; the file list and total size make each step explicit.
- Encrypted, reliable, ordered WebRTC data channels with progress, backpressure, cancellation, and receiver consent.
- Direct connections preferred; optional UDP TURN built into the same executable.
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

## Embedded TURN

Direct WebRTC does not work across every NAT/firewall. Enable the built-in **IPv4, UDP-only** TURN service when deploying on a reachable host:

```sh
./target/release/mochi \
  --origin https://drop.example.com \
  --trusted-proxy 127.0.0.1 \
  --turn-public-ip YOUR_PUBLIC_IPV4 \
  --turn-port 3478 \
  --turn-min-port 49160 \
  --turn-max-port 49259
```

Open/forward these ports, preserving their numbers:

| Ports           | Purpose                         |
| --------------- | ------------------------------- |
| TCP 443         | HTTPS/WSS at your reverse proxy |
| UDP 3478        | STUN/TURN listener              |
| UDP 49160–49259 | TURN relay allocations          |

The advertised public IP must actually route to the host; this flag does not configure your firewall/NAT. An ordinary HTTP reverse proxy cannot proxy TURN UDP. The UI reports whether the selected connection is direct or relayed. Relayed file contents are still encrypted by WebRTC.

Credentials are generated only after a successful pairing, expire for new allocations after 15 minutes, and are signed with a random in-memory secret regenerated on restart. Existing allocations cache their authenticated key and can keep refreshing past credential expiry; disconnecting WebSocket signaling does not revoke them. Restarting interrupts relayed transfers.

The listener also answers STUN Binding requests. To use it instead of Google's default STUN service, add `--stun-url stun:YOUR_PUBLIC_IPV4:3478`. STUN discovery has a separate rate budget from TURN allocation/authentication requests.

**Deployment boundaries:** This is a small self-hosted relay, not a hardened multi-tenant TURN service. The relay port range bounds socket availability, not bandwidth. [Admission limits](#abuse-limits) bound TURN nonce-producing requests to at most 18,040/hour. ChannelData and Send indications are not throttled by these control-plane budgets. Irrelevant STUN responses/indications and invalid packet framing are silently dropped. TURN dependency logs are capped globally at 2/second with a burst of 10, including when more verbose `RUST_LOG` settings are enabled; suppressed entries are discarded, not queued. Application logs are unaffected. Source spoofing can still exhaust admission capacity; this is not a network-level UDP denial-of-service defense. Anyone able to create two browser sessions can pair and obtain temporary relay credentials. Before exposing it publicly, apply network isolation, egress firewalling, edge rate limits/access control, and bandwidth limits appropriate to your deployment. Pairing is not an authenticated user account or an abuse-prevention system.

Relay sockets reject private, loopback, link-local, CGNAT, multicast, reserved, documentation, and IPv6 destination addresses by default. This is defense in depth; it cannot determine whether a globally addressed destination belongs to sensitive infrastructure. Use a dedicated network environment with explicit egress controls.

For **trusted local tests only**, `--turn-allow-private-peers --turn-public-ip 127.0.0.1` disables destination filtering. Never use that override on an untrusted/public deployment.

UDP-blocked networks may still fail. TURN over TCP/TLS, external TURN configuration, and IPv6 relay listeners are not implemented. For a larger deployment or TCP/TLS fallback, a dedicated TURN service such as coturn is the next step.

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
| UDP STUN Binding requests                             | 10/sec / 40                      | 100/sec / 200             |
| UDP TURN control requests                             | 1/sec / 12                       | 5/sec / 40                |

- Rejected HTTP requests receive **429**, `Retry-After`, and `Cache-Control: no-store`. Invalid/missing trusted-proxy identity still returns 400. Origin rejection remains 403; WebSocket connection-capacity exhaustion remains 503.
- Each HTTP/handshake source table holds at most 8,192 IPs; each STUN/TURN table holds at most 1,024. Idle entries expire after 60 seconds. A full table rejects new identities rather than evicting active budgets; HTTP table saturation returns `Retry-After: 60` rather than the usual one second.
- Each connected WebSocket permits 150 received messages per 10-second window, including Ping/Pong control messages, then disconnects. This counts assembled messages, not individual wire continuation frames. Pairing guesses remain limited to 10/IP/minute across reconnects.
- Shared NAT users share IP budgets. Global exhaustion can affect unrelated users. `/healthz` is also limited, and forwarded health probes share their proxy's identity; avoid restart loops on transient 429 responses.
- Keep the HTTP backend private behind a reverse proxy with TCP connection limits and request/idle timeouts. Use host/network UDP and bandwidth controls for public TURN. These application limits neither stop volumetric attacks nor prevent credential holders from consuming relay bandwidth.

## Intentional first-version limits

- **Up to 20 files per drop: 250 MiB total on confirmed direct connections, 100 MiB on relayed or undetermined routes**, with one outgoing and one incoming drop at a time. The UI labels these as MB and shows the current limit. Both offering and accepting sample the selected ICE route afresh; missing, failed, or timed-out stats never authorize the higher limit. Accepted transfers can finish if the route subsequently changes. These browser limits are not server-enforced TURN bandwidth quotas.
- Received files are assembled in browser memory. ZIPs still prepare automatically for multi-file drops, including larger direct drops. Preparing a ZIP uses additional memory, so peak memory can be several times the drop size. This is not a streaming-to-disk implementation; desktop browser coverage does not establish memory reliability on every phone.
- ZIPs are prepared locally in a dedicated worker, without compression to avoid wasting time on already-compressed photos/videos. Large Blobs are read in small pieces to avoid WebKit's whole-Blob read buffering failures; the complete archive is still built in memory. No file contents are uploaded to an archive service. ZIP download names include the receiver's local date and time, such as `mochi-2026-05-31_14-32-08.zip`. Archive paths are flattened and duplicate filenames receive unique suffixes; originals remain individually downloadable.
- One completed drop is retained alongside the next offer. An offer or refusal never removes it. Save it before explicitly choosing **Receive & replace** for the next stack, or starting a new drop. Completed downloads survive a peer disconnect, but not a refresh/closed tab.
- Keep both devices on the current app version; older clients reject drops above 100 MiB. Refresh both devices after upgrading from the original single-file protocol. Old and new open tabs do not interoperate; save any pending downloads before refreshing.
- No resumable transfers, directory transfers, queued drops, background mobile transfers, automatic nearby discovery, or cross-network availability guarantee.
- Offers time out after five minutes; stalled transfers cancel after one minute. Browser suspension/locking can interrupt transfers.
- Plain HTTP/WebSocket listener; HTTPS termination is external. TURN is opt-in and UDP-only.

## Development and checks

```sh
mise run lint                   # TypeScript type checking and compiler lint rules
mise run check                  # Formatting, TS lint/build, JS tests, Rust fmt/clippy/tests
mise exec -- npx playwright install chromium webkit
mise run e2e                    # Real Chromium and WebKit file transfers
mise exec -- npm run format     # Format frontend/docs and Rust
mise run build                  # Release binary with embedded UI
```

`tsconfig.json` is the source of truth for TypeScript linting across the app, unit tests, browser tests, and tool configs. `mise run lint` (or `npm run lint`) runs the compiler without emitting files: strict type checks, unused locals/parameters, missing returns, switch fallthrough, explicit overrides, and Vite-compatible module checks. Builds run the same lint command, so `mise run check` includes it too. Prettier handles formatting separately; no additional JavaScript linting framework is needed.

The browser tests start their own server on port 3100 and local-only TURN on UDP 3479 / 49300–49399. They verify the actual file-picker flow, byte-for-byte multi-chunk and empty-file downloads, mixed file stacks, individual and ZIP downloads (including duplicate and Unicode filenames), route-aware size/count limits, a complete 250 MiB direct drop with individual and automatic ZIP downloads, forced relay, direct ICE, refusal, reused codes, real QR-image decoding and automatic pairing, invalid invite recovery, remembered names, live name changes, blocked browser storage, connecting/connected states, and mobile layout. WebKit coverage targets the Safari engine because this is intended for sharing with phones; desktop automation is not a substitute for testing actual iOS lifecycle restrictions. Tests use separate browser contexts, but run on one host: real cross-network NAT traversal still needs deployment testing.

### Layout

```text
src/main.rs           HTTP/static assets, WebSocket lifecycle, CLI
src/pairing.rs        In-memory pairing, limits, typed signaling
src/relay.rs          Optional STUN/TURN with admission and filtered destinations
src/rate_limit.rs     Bounded token buckets and per-IP admission
src/logging.rs        Logging setup and TURN log-volume cap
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

Run `mochi --help` for all flags. `MOCHI_BIND`, `MOCHI_ORIGIN`, `MOCHI_TRUSTED_PROXY`, `MOCHI_STUN_URL`, and `MOCHI_TURN_PUBLIC_IP` are also accepted as environment variables.

## License

MIT.
