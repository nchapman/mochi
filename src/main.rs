mod ice;
mod names;
mod pairing;
mod rate_limit;

use std::{
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Extension, Router,
    extract::{
        ConnectInfo, Request, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use clap::Parser;
use futures_util::{SinkExt, StreamExt};
use pairing::{ClientMessage, Lobby, ServerMessage};
use rate_limit::{IpLimiter, Quota};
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
    #[command(flatten)]
    turn: ice::TurnOptions,
}

#[derive(Embed)]
#[folder = "web/dist/"]
struct Assets;

struct AppState {
    lobby: Mutex<Lobby>,
    origin: Option<String>,
    trusted_proxies: Vec<IpAddr>,
    stun_url: String,
    turn: Option<ice::TurnConfig>,
    connections: Arc<tokio::sync::Semaphore>,
    admission: Mutex<HttpAdmission>,
}

#[derive(Clone, Copy)]
struct ClientIp(IpAddr);

struct HttpAdmission {
    epoch: Instant,
    requests: IpLimiter,
    upgrades: IpLimiter,
}

impl Default for HttpAdmission {
    fn default() -> Self {
        Self {
            epoch: Instant::now(),
            requests: IpLimiter::new(
                Quota {
                    rate: 30,
                    burst: 120,
                },
                Quota {
                    rate: 500,
                    burst: 2000,
                },
                8192,
            ),
            upgrades: IpLimiter::new(
                Quota { rate: 2, burst: 30 },
                Quota {
                    rate: 50,
                    burst: 200,
                },
                8192,
            ),
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "mochi=info".into()),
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
    let turn = options.turn.build()?;
    let state = Arc::new(AppState {
        lobby: Mutex::new(Lobby::default()),
        origin: options.origin,
        trusted_proxies: options.trusted_proxy,
        stun_url: options.stun_url,
        turn,
        connections: Arc::new(tokio::sync::Semaphore::new(2048)),
        admission: Mutex::default(),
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
    result?;
    Ok(())
}

fn app(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws", get(upgrade))
        .route("/healthz", get(|| async { "ok" }))
        .fallback(asset)
        .layer(middleware::from_fn_with_state(state.clone(), admit_http))
        .with_state(state)
}

async fn admit_http(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    mut request: Request,
    next: Next,
) -> Response {
    // Local readiness probes need no forwarding headers. Proxy health requests
    // deliberately share the proxy's budget; all other routes require valid XFF.
    let ip = if request.uri().path() == "/healthz" {
        addr.ip()
    } else {
        match client_ip(request.headers(), addr.ip(), &state.trusted_proxies) {
            Ok(ip) => ip,
            Err(()) => return StatusCode::BAD_REQUEST.into_response(),
        }
    };
    let admission = {
        let mut limits = state.admission.lock().unwrap();
        let now = limits.epoch.elapsed();
        limits.requests.allow(ip, now).and_then(|()| {
            if request.uri().path() == "/ws" {
                limits.upgrades.allow(ip, now)
            } else {
                Ok(())
            }
        })
    };
    if let Err(seconds) = admission {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [
                (header::RETRY_AFTER, seconds.to_string()),
                (header::CACHE_CONTROL, "no-store".into()),
            ],
            "Too many requests. Try again shortly.",
        )
            .into_response();
    }
    request.extensions_mut().insert(ClientIp(ip));
    next.run(request).await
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
    Extension(ClientIp(ip)): Extension<ClientIp>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !allowed_origin(&headers, state.origin.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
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
                    if let Some(turn) = &state.turn {
                        match turn.ice_server() {
                            Ok(server) => ice_servers.push(server),
                            Err(error) => { tracing::error!(%error, "Could not issue TURN credentials"); break; }
                        }
                    }
                    json["ice_servers"] = ice_servers.into();
                }
                Message::Text(json.to_string().into())
            },
            incoming = stream.next() => {
                let Some(Ok(incoming)) = incoming else { break; };
                if window.elapsed() >= Duration::from_secs(10) { window = Instant::now(); count = 0; }
                count += 1;
                if count > 150 { break; }
                match incoming {
                    Message::Text(text) => {
                        last_seen = Instant::now();
                        let result = match serde_json::from_str::<ClientMessage>(&text) {
                            Ok(message) => state.lobby.lock().unwrap().handle(id, message, Instant::now()),
                            Err(_) => Err("Unrecognized message. Refresh and try again."),
                        };
                        if let Err(message) = result
                            && !state.lobby.lock().unwrap().send(id, ServerMessage::Error { message: message.into() }) { break; }
                        continue;
                    },
                    Message::Pong(_) => { last_seen = Instant::now(); continue; },
                    Message::Ping(data) => Message::Pong(data),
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
    use axum::{body::Body, http::Method};
    use tokio_tungstenite::{
        connect_async,
        tungstenite::{Error as WsError, Message as WsMessage, client::IntoClientRequest},
    };
    use tower::ServiceExt;

    fn test_state(trusted_proxies: Vec<IpAddr>) -> Arc<AppState> {
        let state = Arc::new(AppState {
            lobby: Mutex::default(),
            origin: None,
            trusted_proxies,
            stun_url: String::new(),
            turn: None,
            connections: Arc::new(tokio::sync::Semaphore::new(10)),
            admission: Mutex::default(),
        });
        // Freeze admission refill without changing the real network/heartbeat clocks.
        state.admission.lock().unwrap().epoch = Instant::now() + Duration::from_secs(3600);
        state
    }

    fn http_app(trusted: bool) -> Router {
        let state = test_state(if trusted {
            vec!["127.0.0.1".parse().unwrap()]
        } else {
            vec![]
        });
        state.admission.lock().unwrap().requests = IpLimiter::new(
            Quota { rate: 1, burst: 2 },
            Quota {
                rate: 100,
                burst: 100,
            },
            100,
        );
        app(state)
    }

    fn http_request(path: &str, forwarded: Option<&str>) -> Request {
        let mut request = Request::builder()
            .uri(path)
            .extension(ConnectInfo("127.0.0.1:1234".parse::<SocketAddr>().unwrap()));
        if let Some(ip) = forwarded {
            request = request.header("x-forwarded-for", ip);
        }
        request.body(Body::empty()).unwrap()
    }

    #[tokio::test]
    async fn http_budget_covers_assets_missing_paths_health_and_bad_upgrades() {
        for (path, status) in [
            ("/", StatusCode::OK),
            ("/missing", StatusCode::NOT_FOUND),
            ("/healthz", StatusCode::OK),
            ("/ws", StatusCode::BAD_REQUEST),
        ] {
            let router = http_app(false);
            for _ in 0..2 {
                assert_eq!(
                    router
                        .clone()
                        .oneshot(http_request(path, None))
                        .await
                        .unwrap()
                        .status(),
                    status
                );
            }
            let response = router.oneshot(http_request(path, None)).await.unwrap();
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS, "{path}");
            assert_eq!(response.headers()[header::RETRY_AFTER], "1");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        let router = http_app(false);
        for _ in 0..2 {
            let mut request = http_request("/healthz", None);
            *request.method_mut() = Method::POST;
            assert_eq!(
                router.clone().oneshot(request).await.unwrap().status(),
                StatusCode::METHOD_NOT_ALLOWED
            );
        }
        assert_eq!(
            router
                .oneshot(http_request("/healthz", None))
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    #[tokio::test]
    async fn direct_clients_cannot_rotate_forwarding_headers_to_reset_http_budget() {
        let router = http_app(false);
        for ip in ["192.0.2.1", "192.0.2.2"] {
            assert_eq!(
                router
                    .clone()
                    .oneshot(http_request("/", Some(ip)))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::OK
            );
        }
        assert_eq!(
            router
                .clone()
                .oneshot(http_request("/", Some("192.0.2.3")))
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        let mut another = http_request("/", None);
        another
            .extensions_mut()
            .insert(ConnectInfo("192.0.2.4:1234".parse::<SocketAddr>().unwrap()));
        assert_eq!(
            router.oneshot(another).await.unwrap().status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn trusted_proxy_http_identity_is_required_and_isolates_budgets() {
        let router = http_app(true);
        for forwarded in [None, Some("invalid")] {
            assert_eq!(
                router
                    .clone()
                    .oneshot(http_request("/", forwarded))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::BAD_REQUEST
            );
        }
        let mut duplicate = http_request("/", Some("192.0.2.1"));
        duplicate
            .headers_mut()
            .append("x-forwarded-for", "192.0.2.2".parse().unwrap());
        assert_eq!(
            router.clone().oneshot(duplicate).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
        for _ in 0..2 {
            assert_eq!(
                router
                    .clone()
                    .oneshot(http_request("/", Some("192.0.2.1, 127.0.0.1")))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::OK
            );
        }
        assert_eq!(
            router
                .clone()
                .oneshot(http_request("/", Some("192.0.2.1")))
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            router
                .clone()
                .oneshot(http_request("/", Some("192.0.2.2")))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            router
                .oneshot(http_request("/healthz", None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn malformed_upgrades_have_a_separate_tighter_budget() {
        let state = test_state(vec![]);
        state.admission.lock().unwrap().upgrades = IpLimiter::new(
            Quota { rate: 1, burst: 2 },
            Quota {
                rate: 100,
                burst: 100,
            },
            100,
        );
        let router = app(state);
        for _ in 0..2 {
            assert_eq!(
                router
                    .clone()
                    .oneshot(http_request("/ws", None))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::BAD_REQUEST
            );
        }
        assert_eq!(
            router
                .clone()
                .oneshot(http_request("/ws", None))
                .await
                .unwrap()
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            router
                .oneshot(http_request("/", None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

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
    async fn websocket_control_flood_is_closed() {
        let state = test_state(vec![]);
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
        let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert(header::ORIGIN, format!("http://{addr}").parse().unwrap());
        let (mut client, _) = connect_async(request).await.unwrap();
        for _ in 0..160 {
            if client.send(WsMessage::Pong(vec![].into())).await.is_err() {
                break;
            }
        }
        let closed = tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(Ok(message)) = client.next().await {
                if matches!(message, WsMessage::Close(_)) {
                    break;
                }
            }
        })
        .await;
        server.abort();
        assert!(
            closed.is_ok(),
            "control traffic must consume the message budget"
        );
    }

    #[tokio::test]
    async fn websocket_pairs_relays_and_cleans_up_without_turn() {
        check_pairing(None).await;
    }

    #[tokio::test]
    async fn external_turn_credentials_are_only_sent_after_pairing() {
        let turn = ice::TurnOptions {
            urls: vec![
                "turn:relay.example.com:3478?transport=udp".into(),
                "turns:relay.example.com:443?transport=tcp".into(),
            ],
            secret: Some("integration-shared-secret".into()),
        }
        .build()
        .unwrap();
        check_pairing(turn).await;
    }

    async fn check_pairing(turn: Option<ice::TurnConfig>) {
        let expected_urls = turn
            .as_ref()
            .map(|config| config.ice_server().unwrap()["urls"].clone());
        let mut state = test_state(vec![]);
        Arc::get_mut(&mut state).unwrap().turn = turn;
        state.admission.lock().unwrap().upgrades = IpLimiter::new(
            Quota { rate: 1, burst: 3 },
            Quota {
                rate: 100,
                burst: 100,
            },
            100,
        );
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
        let Err(WsError::Http(rejected)) = connect_async(request()).await else {
            panic!("successful and rejected handshakes must consume admission");
        };
        assert_eq!(rejected.status(), StatusCode::TOO_MANY_REQUESTS);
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
        let other_welcome = next(&mut b).await;
        for message in [&welcome, &other_welcome] {
            assert_eq!(message["type"], "welcome");
            assert!(message.get("ice_servers").is_none());
            assert!(!message.to_string().contains("integration-shared-secret"));
        }
        b.send(WsMessage::Text(
            serde_json::json!({"type": "join", "code": welcome["code"]})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let paired_a = next(&mut a).await;
        let paired_b = next(&mut b).await;
        assert_eq!(paired_a["initiator"], false);
        assert_eq!(paired_b["initiator"], true);
        for message in [&paired_a, &paired_b] {
            let servers = message["ice_servers"].as_array().unwrap();
            if let Some(urls) = &expected_urls {
                assert_eq!(servers.len(), 1);
                assert_eq!(&servers[0]["urls"], urls);
                assert_eq!(servers[0]["credentialType"], "password");
                assert!(!servers[0]["credential"].as_str().unwrap().is_empty());
                assert_ne!(
                    paired_a["ice_servers"][0]["username"],
                    paired_b["ice_servers"][0]["username"]
                );
            } else {
                assert!(servers.is_empty());
            }
            assert!(!message.to_string().contains("integration-shared-secret"));
        }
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
