mod names;
mod pairing;
mod relay;

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Router,
    extract::{
        ConnectInfo, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use clap::Parser;
use futures_util::{SinkExt, StreamExt};
use pairing::{ClientMessage, Lobby, ServerMessage};
use rust_embed::Embed;
use tokio::sync::mpsc;

#[derive(Parser)]
#[command(version, about = "Mochi — a tiny peer-to-peer file drop")]
struct Options {
    #[arg(long, env = "MOCHI_BIND", default_value = "127.0.0.1:3000")]
    bind: SocketAddr,
    /// Exact browser origin, e.g. https://drop.example.com. Required behind a proxy.
    #[arg(long, env = "MOCHI_ORIGIN")]
    origin: Option<String>,
    /// Accept X-Forwarded-For only from these exact proxy IPs. Repeat or comma-separate.
    #[arg(long, env = "MOCHI_TRUSTED_PROXY", value_delimiter = ',')]
    trusted_proxy: Vec<IpAddr>,
    #[arg(
        long,
        env = "MOCHI_STUN_URL",
        default_value = "stun:stun.l.google.com:19302"
    )]
    stun_url: String,
    /// Enable embedded UDP TURN, advertising this reachable IPv4 address.
    #[arg(long, env = "MOCHI_TURN_PUBLIC_IP")]
    turn_public_ip: Option<Ipv4Addr>,
    #[arg(long, default_value_t = 3478)]
    turn_port: u16,
    #[arg(long, default_value_t = 49160)]
    turn_min_port: u16,
    #[arg(long, default_value_t = 49259)]
    turn_max_port: u16,
    /// UNSAFE on public hosts: allow TURN to reach private networks (local testing only).
    #[arg(long)]
    turn_allow_private_peers: bool,
}

#[derive(Embed)]
#[folder = "web/dist/"]
struct Assets;

struct AppState {
    lobby: Mutex<Lobby>,
    origin: Option<String>,
    trusted_proxies: Vec<IpAddr>,
    stun_url: String,
    relay: Option<relay::Relay>,
    connections: Arc<tokio::sync::Semaphore>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "mochi=info,turn=error".into()),
        )
        .init();
    let options = Options::parse();
    if let Some(origin) = &options.origin {
        let uri: Uri = origin.parse()?;
        anyhow::ensure!(
            matches!(uri.scheme_str(), Some("http" | "https"))
                && uri.authority().is_some()
                && uri.path() == "/"
                && uri.query().is_none()
                && !origin.ends_with('/'),
            "--origin must be an exact http(s) origin without a trailing slash"
        );
    }
    let relay = match options.turn_public_ip {
        Some(ip) => Some(
            relay::Relay::start(
                ip,
                options.turn_port,
                options.turn_min_port,
                options.turn_max_port,
                options.turn_allow_private_peers,
            )
            .await?,
        ),
        None => None,
    };
    let state = Arc::new(AppState {
        lobby: Mutex::new(Lobby::default()),
        origin: options.origin,
        trusted_proxies: options.trusted_proxy,
        stun_url: options.stun_url,
        relay,
        connections: Arc::new(tokio::sync::Semaphore::new(2048)),
    });
    let sweeper_state = state.clone();
    let sweeper = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        loop {
            interval.tick().await;
            sweeper_state.lobby.lock().unwrap().expire(Instant::now());
        }
    });
    let listener = tokio::net::TcpListener::bind(options.bind).await?;
    tracing::info!(address = %listener.local_addr()?, "Mochi is ready");
    let result = axum::serve(
        listener,
        app(state.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await;
    sweeper.abort();
    if let Some(relay) = &state.relay {
        relay.close().await?;
    }
    result?;
    Ok(())
}

fn app(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws", get(upgrade))
        .route("/healthz", get(|| async { "ok" }))
        .fallback(asset)
        .with_state(state)
}

fn allowed_origin(headers: &HeaderMap, configured: Option<&str>) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if let Some(expected) = configured {
        return origin == expected;
    }
    let Ok(uri) = origin.parse::<Uri>() else {
        return false;
    };
    matches!(uri.scheme_str(), Some("http" | "https"))
        && uri.authority().map(|v| v.as_str())
            == headers.get(header::HOST).and_then(|v| v.to_str().ok())
}

// Walk from the socket toward the client; stop at the first untrusted hop.
// Never honor forwarding headers from a direct/untrusted TCP peer.
fn client_ip(headers: &HeaderMap, peer: IpAddr, trusted: &[IpAddr]) -> Result<IpAddr, ()> {
    if !trusted.contains(&peer) {
        return Ok(peer);
    }
    let values: Vec<_> = headers.get_all("x-forwarded-for").iter().collect();
    if values.len() != 1 {
        return Err(());
    }
    let text = values[0].to_str().map_err(|_| ())?;
    if text.len() > 1024 {
        return Err(());
    }
    let chain: Vec<IpAddr> = text
        .split(',')
        .map(|part| part.trim().parse().map_err(|_| ()))
        .collect::<Result<_, _>>()?;
    if chain.is_empty() || chain.len() > 16 {
        return Err(());
    }
    let mut current = peer;
    for address in chain.into_iter().rev() {
        if !trusted.contains(&current) {
            break;
        }
        current = address;
    }
    Ok(current)
}

async fn upgrade(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !allowed_origin(&headers, state.origin.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(ip) = client_ip(&headers, addr.ip(), &state.trusted_proxies) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(permit) = state.connections.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(64 * 1024)
        .max_frame_size(64 * 1024)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            connection(socket, state, ip).await;
        })
}

async fn connection(socket: WebSocket, state: Arc<AppState>, ip: IpAddr) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::channel(64);
    let registration = state.lobby.lock().unwrap().register(ip, tx, Instant::now());
    let id = match registration {
        Ok(id) => id,
        Err(message) => {
            let json = serde_json::to_string(&ServerMessage::Error {
                message: message.into(),
            })
            .unwrap();
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                sink.send(Message::Text(json.into())),
            )
            .await;
            return;
        }
    };
    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
    let mut last_seen = Instant::now();
    let mut window = Instant::now();
    let mut count = 0;
    loop {
        let outbound = tokio::select! {
            outgoing = rx.recv() => {
                let Some(outgoing) = outgoing else { break; };
                let paired = matches!(outgoing, ServerMessage::Paired { .. });
                let mut json = serde_json::to_value(outgoing).unwrap();
                if paired {
                    let mut ice_servers = vec![];
                    if !state.stun_url.is_empty() { ice_servers.push(serde_json::json!({ "urls": state.stun_url })); }
                    if let Some(relay) = &state.relay {
                        match relay.ice_server() {
                            Ok(server) => ice_servers.push(server),
                            Err(error) => { tracing::error!(%error, "Could not issue TURN credentials"); break; }
                        }
                    }
                    json["ice_servers"] = ice_servers.into();
                }
                Message::Text(json.to_string().into())
            },
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        if window.elapsed() >= Duration::from_secs(10) { window = Instant::now(); count = 0; }
                        count += 1;
                        if count > 150 { break; }
                        let result = match serde_json::from_str::<ClientMessage>(&text) {
                            Ok(message) => state.lobby.lock().unwrap().handle(id, message, Instant::now()),
                            Err(_) => Err("Unrecognized message. Refresh and try again."),
                        };
                        if let Err(message) = result
                            && !state.lobby.lock().unwrap().send(id, ServerMessage::Error { message: message.into() }) { break; }
                        continue;
                    },
                    Some(Ok(Message::Pong(_))) => { last_seen = Instant::now(); continue; },
                    Some(Ok(Message::Ping(data))) => Message::Pong(data),
                    _ => break,
                }
            },
            _ = heartbeat.tick() => {
                if last_seen.elapsed() > Duration::from_secs(60) { break; }
                Message::Ping(vec![].into())
            },
        };
        if !matches!(
            tokio::time::timeout(Duration::from_secs(10), sink.send(outbound)).await,
            Ok(Ok(()))
        ) {
            break;
        }
    }
    state.lobby.lock().unwrap().remove(id);
}

async fn asset(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let Some(file) = Assets::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.into()), (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()), (header::REFERRER_POLICY, "no-referrer".into()), (header::CONTENT_SECURITY_POLICY, "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'".into())], file.data).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::{
        connect_async,
        tungstenite::{Message as WsMessage, client::IntoClientRequest},
    };

    #[test]
    fn checks_origin_without_trusting_forwarded_headers() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "localhost:3000".parse().unwrap());
        assert!(!allowed_origin(&headers, None));
        headers.insert(header::ORIGIN, "http://localhost:3000".parse().unwrap());
        assert!(allowed_origin(&headers, None));
        assert!(!allowed_origin(&headers, Some("https://drop.example.com")));
        headers.insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert!(!allowed_origin(&headers, None));
        headers.insert(header::ORIGIN, "null".parse().unwrap());
        assert!(!allowed_origin(&headers, None));
    }

    #[test]
    fn forwarding_requires_explicit_trust_and_stops_at_untrusted_hop() {
        let proxy: IpAddr = "127.0.0.1".parse().unwrap();
        let client: IpAddr = "203.0.113.1".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            "198.51.100.9, 203.0.113.1".parse().unwrap(),
        );
        assert_eq!(client_ip(&headers, proxy, &[]), Ok(proxy));
        assert_eq!(client_ip(&headers, proxy, &[proxy]), Ok(client));
        headers.insert("x-forwarded-for", "bad, 203.0.113.1".parse().unwrap());
        assert!(client_ip(&headers, proxy, &[proxy]).is_err());
        headers.remove("x-forwarded-for");
        assert!(client_ip(&headers, proxy, &[proxy]).is_err());
        assert_eq!(client_ip(&headers, client, &[proxy]), Ok(client));
    }

    #[test]
    fn trusted_proxy_clients_have_isolated_quotas() {
        let proxy = "127.0.0.1".parse().unwrap();
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let mut receivers = vec![];
        for octet in 1..=40 {
            let mut headers = HeaderMap::new();
            headers.insert(
                "x-forwarded-for",
                format!("203.0.113.{octet}").parse().unwrap(),
            );
            let ip = client_ip(&headers, proxy, &[proxy]).unwrap();
            let (tx, rx) = mpsc::channel(64);
            let id = lobby.register(ip, tx, now).unwrap();
            receivers.push(rx);
            // Previous clients exhausted their guess budget, not this client's.
            for _ in 0..10 {
                assert!(
                    lobby
                        .handle(
                            id,
                            ClientMessage::Join {
                                code: "wrong".into()
                            },
                            now
                        )
                        .unwrap_err()
                        .contains("isn't available")
                );
            }
        }
    }

    #[tokio::test]
    async fn websocket_pairs_relays_and_cleans_up() {
        let state = Arc::new(AppState {
            lobby: Mutex::default(),
            origin: None,
            trusted_proxies: vec![],
            stun_url: String::new(),
            relay: None,
            connections: Arc::new(tokio::sync::Semaphore::new(10)),
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                app(state).into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        let request = || {
            let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
            req.headers_mut()
                .insert(header::ORIGIN, format!("http://{addr}").parse().unwrap());
            req
        };
        assert!(connect_async(format!("ws://{addr}/ws")).await.is_err());
        let (mut a, _) = connect_async(request()).await.unwrap();
        let (mut b, _) = connect_async(request()).await.unwrap();
        async fn next(
            ws: &mut tokio_tungstenite::WebSocketStream<
                tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
            >,
        ) -> serde_json::Value {
            loop {
                let message = tokio::time::timeout(Duration::from_secs(3), ws.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                if let WsMessage::Text(text) = message {
                    return serde_json::from_str(&text).unwrap();
                }
            }
        }
        let welcome = next(&mut a).await;
        assert_eq!(next(&mut b).await["type"], "welcome");
        b.send(WsMessage::Text(
            serde_json::json!({"type": "join", "code": welcome["code"]})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        assert_eq!(next(&mut a).await["initiator"], false);
        assert_eq!(next(&mut b).await["initiator"], true);
        a.send(WsMessage::Text(
            r#"{"type":"signal","signal":{"kind":"description","type":"offer","sdp":"test"}}"#
                .into(),
        ))
        .await
        .unwrap();
        assert_eq!(next(&mut b).await["signal"]["sdp"], "test");
        a.close(None).await.unwrap();
        assert_eq!(next(&mut b).await["type"], "peer_left");
        server.abort();
    }
}
