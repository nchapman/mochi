# Deploy with Vamos

Deploy from the repository root using Vamos v0.9.0 or later. [`vamos.yaml`](../vamos.yaml) defines the `mochi` app on the registered server `iof3021`:

| Service | Public endpoint            | How traffic reaches it                                                                                                  |
| ------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `web`   | `https://hellomochi.org`   | Caddy terminates HTTPS and forwards HTTP and WebSocket requests to Mochi on the app bridge.                             |
| `turn`  | `turn.hellomochi.org:3478` | Coturn binds directly to the host IPv4 address. Clients connect over UDP or TCP; allocations use UDP ports 49160–53255. |

## Deploy an update

```sh
vamos validate
vamos deploy --server iof3021 --service web
vamos status --server iof3021 --app mochi
```

For a relay update, deploy `--service turn` instead. Replacing the relay interrupts active allocations. A web-only update does not restart the relay. Neither deployment changes DNS.

Both services reference the same Vamos secret, `turn-secret`. **Do not regenerate it for routine updates.** For a new installation, stage a 64-character hex value before deploying both services. For example, `openssl rand -hex 32 | vamos secrets stage --server iof3021 --app mochi --stdin turn-secret` supplies the value without putting it in Git or a command argument. Mochi uses it to issue temporary credentials after pairing; coturn reads it at startup. If rotating it, update both services in the same maintenance window.

## Network settings

Both production hostnames have DNS A records pointing to the server. The web domain is a Vamos HTTP alias; the TURN hostname is not an HTTP route and needs no certificate for the configured `turn:` transports. The firewall must allow web traffic (TCP 80/443), TURN (UDP/TCP 3478), and the UDP allocation range. Host networking does not open those ports automatically.

On a different host, update [`deploy/turn/turnserver.conf`](../deploy/turn/turnserver.conf) to bind to the correct public IPv4 address. Check the actual Caddy peer address before setting `MOCHI_TRUSTED_PROXY`; do not trust an entire bridge subnet. The relay configuration restricts peer destinations and sets per-user, total-allocation, and per-session bandwidth limits. These are not a monthly traffic cap.

## Verify the release

1. Check `vamos status --server iof3021 --app mochi`. Both services should be running; the `hellomochi.org` domain should show `route=configured DNS=matches-host certificate=ready HTTPS=ready`. A host-network service has no HTTP URL in status.
2. From outside the server, run `curl -fsS https://hellomochi.org/healthz` and expect `ok`. This checks HTTPS, not WebSocket pairing or TURN.
3. Pair two browser sessions at `https://hellomochi.org` and compare a downloaded file byte-for-byte with its source. Check the connection badge for **Direct**. Repeat with a relay-only test client restricted to the UDP TURN URL, then the TCP TURN URL; both runs should show **Relayed** and produce identical file bytes. A successful direct transfer does not exercise the relay.
