//! Opt-in UDP TURN service. Issue `ice_server()` credentials only in paired
//! websocket messages, never in public configuration or logs.
//!
//! Forward the listener port and inclusive relay port range as UDP. `public_ip`
//! must be the externally reachable address (or LAN address for explicit tests).
//! Destination filtering is defense in depth, not a substitute for egress
//! firewalling: public addresses can still route to sensitive local services.
//! This service supplies neither bandwidth quotas nor protection from abuse by
//! credential holders. Call `close()` explicitly during shutdown.

use std::{
    any::Any,
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use crate::rate_limit::{IpLimiter, Quota};
use anyhow::{Result, ensure};
use async_trait::async_trait;
use rand::{Rng, distr::Alphanumeric};
use tokio::net::UdpSocket;
use turn::{
    auth::{LongTermAuthHandler, generate_long_term_credentials},
    relay::{RelayAddressGenerator, relay_range::RelayAddressGeneratorRanges},
    server::{
        Server,
        config::{ConnConfig, ServerConfig},
    },
};
use webrtc_util::{Conn, vnet::net::Net};

/// Private server and ephemeral signing secret; intentionally not `Debug`.
pub struct Relay {
    server: Server,
    secret: String,
    public_ip: Ipv4Addr,
    port: u16,
}

impl Relay {
    /// Start an IPv4 UDP listener on all interfaces.
    ///
    /// Pass `false` for `allow_private_peers` in production. Setting it to `true`
    /// disables destination filtering entirely: credential holders can send UDP
    /// to loopback, LAN, metadata endpoints and other internal services. Use only
    /// for trusted LAN/tests, preferably with network isolation/egress rules.
    pub async fn start(
        public_ip: Ipv4Addr,
        port: u16,
        min_port: u16,
        max_port: u16,
        allow_private_peers: bool,
    ) -> Result<Self> {
        ensure!(port != 0, "TURN listener port must be nonzero");
        ensure!(
            min_port != 0 && min_port <= max_port,
            "invalid TURN relay port range"
        );
        ensure!(
            !(min_port..=max_port).contains(&port),
            "TURN listener port overlaps relay port range"
        );
        ensure!(
            allow_private_peers || is_global_destination(public_ip.into()),
            "TURN public IP must be global unless private peers are explicitly allowed"
        );
        let secret: String = rand::rng()
            .sample_iter(Alphanumeric)
            .take(64)
            .map(char::from)
            .collect();
        let generator = FilteredGenerator {
            inner: RelayAddressGeneratorRanges {
                relay_address: public_ip.into(),
                min_port,
                max_port,
                max_retries: 0,
                address: Ipv4Addr::UNSPECIFIED.to_string(),
                net: Arc::new(Net::new(None)),
            },
            allow_private_peers,
        };
        let listener = Arc::new(UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port)).await?);
        let server = Server::new(ServerConfig {
            conn_configs: vec![ConnConfig {
                conn: Arc::new(AdmissionConn::new(listener)),
                relay_addr_generator: Box::new(generator),
            }],
            realm: "mochi".into(),
            auth_handler: Arc::new(LongTermAuthHandler::new(secret.clone())),
            channel_bind_timeout: Duration::from_secs(600),
            alloc_close_notify: None,
        })
        .await?;
        Ok(Self {
            server,
            secret,
            public_ip,
            port,
        })
    }

    /// Browser RTCIceServer credentials valid for new allocations for 15 minutes.
    /// Existing allocations cache their key and can refresh past credential expiry.
    pub fn ice_server(&self) -> Result<serde_json::Value> {
        let (username, credential) =
            generate_long_term_credentials(&self.secret, Duration::from_secs(15 * 60))?;
        Ok(serde_json::json!({
            "urls": [format!("turn:{}:{}?transport=udp", self.public_ip, self.port)],
            "username": username,
            "credential": credential,
            "credentialType": "password"
        }))
    }

    pub async fn close(&self) -> Result<()> {
        self.server.close().await?;
        Ok(())
    }
}

// Listener-only admission: TURN requests, including authenticated requests,
// can produce upstream stateful nonces. No attribute-based bypass is safe.
// Binding requests never authenticate/create nonces and have a separate budget.
// Over any T seconds: <= floor(40 + 5*T) requests globally and
// <= floor(12 + T) per IP. Thus at most 18,040 nonce-producing requests/hour
// (assuming at most one nonce per request). NAT clients share the IP budget.
// This bounds application nonce state, not UDP/network DoS: spoofed sources can
// still exhaust the global budget or source table. This is intentionally a small
// self-hosted mitigation, not an upstream stateless-nonce implementation.
struct Bucket {
    credit: u128,
    updated: Duration,
}

impl Bucket {
    fn new(burst: u128, now: Duration) -> Self {
        Self {
            credit: burst * 1_000_000_000,
            updated: now,
        }
    }

    fn refill(&mut self, now: Duration, rate: u128, burst: u128) {
        self.credit = (self.credit + now.saturating_sub(self.updated).as_nanos() * rate)
            .min(burst * 1_000_000_000);
        self.updated = now;
    }
}

enum PacketKind {
    Binding,
    Request,
    Data,
}

// Reject irrelevant classes and invalid framing before upstream parsing/logging.
// Attribute validation and authentication remain the TURN implementation's job.
fn packet_kind(packet: &[u8]) -> Option<PacketKind> {
    if packet.len() < 4 {
        return None;
    }
    let kind = u16::from_be_bytes([packet[0], packet[1]]);
    let length = usize::from(u16::from_be_bytes([packet[2], packet[3]]));
    if kind & 0xc000 == 0x4000 {
        let end = 4 + length;
        // UDP ChannelData may omit padding or pad to a four-byte boundary.
        return (packet.len() == end || packet.len() == end.next_multiple_of(4))
            .then_some(PacketKind::Data);
    }
    if packet.len() < 20
        || kind & 0xc000 != 0
        || packet[4..8] != [0x21, 0x12, 0xa4, 0x42]
        || !length.is_multiple_of(4)
        || packet.len() != 20 + length
    {
        return None;
    }
    match kind & 0x0110 {
        0 if kind == 0x0001 => Some(PacketKind::Binding),
        0 => Some(PacketKind::Request),
        0x0010 if kind == 0x0016 => Some(PacketKind::Data), // Send indication
        _ => None,
    }
}

struct RequestAdmission {
    binding: IpLimiter,
    global: Bucket,
    sources: HashMap<IpAddr, Bucket>,
    cleaned: Duration,
}

impl RequestAdmission {
    fn new(now: Duration) -> Self {
        Self {
            binding: IpLimiter::new(
                Quota {
                    rate: 10,
                    burst: 40,
                },
                Quota {
                    rate: 100,
                    burst: 200,
                },
                1024,
            ),
            global: Bucket::new(40, now),
            sources: HashMap::new(),
            cleaned: now,
        }
    }

    fn allow(&mut self, packet: &[u8], ip: IpAddr, now: Duration) -> bool {
        match packet_kind(packet) {
            Some(PacketKind::Binding) => return self.binding.allow(ip, now).is_ok(),
            Some(PacketKind::Data) => return true,
            Some(PacketKind::Request) => {}
            None => return false,
        }
        // At most one bounded scan/minute, not a scan for every nonce/request.
        // Idle expiry exceeds the 12s full-refill interval, so cannot reset debt.
        if now.saturating_sub(self.cleaned) >= Duration::from_secs(60) {
            self.sources
                .retain(|_, b| now.saturating_sub(b.updated) < Duration::from_secs(60));
            self.cleaned = now;
        }
        if !self.sources.contains_key(&ip) && self.sources.len() >= 1024 {
            return false; // Never evict active debt to admit a new/spoofed source.
        }
        let source = self
            .sources
            .entry(ip)
            .or_insert_with(|| Bucket::new(12, now));
        source.refill(now, 1, 12);
        self.global.refill(now, 5, 40);
        if source.credit < 1_000_000_000 || self.global.credit < 1_000_000_000 {
            return false;
        }
        source.credit -= 1_000_000_000;
        self.global.credit -= 1_000_000_000;
        true
    }
}

struct AdmissionConn {
    inner: Arc<dyn Conn + Send + Sync>,
    epoch: Instant,
    admission: Mutex<RequestAdmission>,
}

impl AdmissionConn {
    fn new(inner: Arc<dyn Conn + Send + Sync>) -> Self {
        Self {
            inner,
            epoch: Instant::now(),
            admission: Mutex::new(RequestAdmission::new(Duration::ZERO)),
        }
    }
}

#[async_trait]
impl Conn for AdmissionConn {
    async fn connect(&self, addr: SocketAddr) -> Result<(), webrtc_util::Error> {
        self.inner.connect(addr).await
    }
    async fn recv(&self, buf: &mut [u8]) -> Result<usize, webrtc_util::Error> {
        self.inner.recv(buf).await
    }
    async fn recv_from(&self, buf: &mut [u8]) -> Result<(usize, SocketAddr), webrtc_util::Error> {
        let mut dropped = 0;
        loop {
            let (n, addr) = self.inner.recv_from(buf).await?;
            if self
                .admission
                .lock()
                .unwrap()
                .allow(&buf[..n], addr.ip(), self.epoch.elapsed())
            {
                return Ok((n, addr));
            }
            dropped += 1;
            if dropped == 64 {
                // Yielding alone leaves a reject-only flood continuously runnable.
                // Admitted traffic resets the count; only reject bursts incur a pause.
                tokio::time::sleep(Duration::from_millis(1)).await;
                dropped = 0;
            } else {
                tokio::task::yield_now().await;
            }
        }
    }
    async fn send(&self, buf: &[u8]) -> Result<usize, webrtc_util::Error> {
        self.inner.send(buf).await
    }
    async fn send_to(&self, buf: &[u8], addr: SocketAddr) -> Result<usize, webrtc_util::Error> {
        self.inner.send_to(buf, addr).await
    }
    fn local_addr(&self) -> Result<SocketAddr, webrtc_util::Error> {
        self.inner.local_addr()
    }
    fn remote_addr(&self) -> Option<SocketAddr> {
        self.inner.remote_addr()
    }
    async fn close(&self) -> Result<(), webrtc_util::Error> {
        self.inner.close().await
    }
    fn as_any(&self) -> &(dyn Any + Send + Sync) {
        self
    }
}

// Conservative IPv4 special-purpose denylist. Entire mixed-purpose blocks are
// rejected rather than carving out globally reachable exceptions. IPv6 (including
// mapped IPv4 and transition mechanisms) is denied: this service allocates IPv4.
fn is_global_destination(ip: IpAddr) -> bool {
    let IpAddr::V4(ip) = ip else { return false };
    let [a, b, c, _] = ip.octets();
    !(a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0 && (c == 0 || c == 2))
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113))
}

struct FilteredGenerator {
    inner: RelayAddressGeneratorRanges,
    allow_private_peers: bool,
}

#[async_trait]
impl RelayAddressGenerator for FilteredGenerator {
    fn validate(&self) -> Result<(), turn::Error> {
        self.inner.validate()
    }
    fn supports_family(&self, use_ipv4: bool) -> bool {
        self.inner.supports_family(use_ipv4)
    }
    async fn allocate_conn(
        &self,
        use_ipv4: bool,
        requested_port: u16,
    ) -> Result<(Arc<dyn Conn + Send + Sync>, SocketAddr), turn::Error> {
        let (inner, addr) = self.inner.allocate_conn(use_ipv4, requested_port).await?;
        Ok((
            Arc::new(FilteredConn {
                inner,
                allow_private_peers: self.allow_private_peers,
            }),
            addr,
        ))
    }
}

struct FilteredConn {
    inner: Arc<dyn Conn + Send + Sync>,
    allow_private_peers: bool,
}

impl FilteredConn {
    fn check(&self, addr: SocketAddr) -> Result<(), webrtc_util::Error> {
        if self.allow_private_peers || is_global_destination(addr.ip()) {
            Ok(())
        } else {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "TURN destination is not a global IPv4 address",
            )
            .into())
        }
    }
}

#[async_trait]
impl Conn for FilteredConn {
    // Allocation sockets are unconnected. Forbid connected operations rather
    // than introduce a mutable peer address / check-then-connect race.
    async fn connect(&self, _addr: SocketAddr) -> Result<(), webrtc_util::Error> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "unconnected TURN relay only",
        )
        .into())
    }
    async fn send(&self, _buf: &[u8]) -> Result<usize, webrtc_util::Error> {
        Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "use checked send_to").into())
    }
    async fn send_to(&self, buf: &[u8], target: SocketAddr) -> Result<usize, webrtc_util::Error> {
        self.check(target)?;
        self.inner.send_to(buf, target).await
    }
    async fn recv(&self, buf: &mut [u8]) -> Result<usize, webrtc_util::Error> {
        self.inner.recv(buf).await
    }
    async fn recv_from(&self, buf: &mut [u8]) -> Result<(usize, SocketAddr), webrtc_util::Error> {
        self.inner.recv_from(buf).await
    }
    fn local_addr(&self) -> Result<SocketAddr, webrtc_util::Error> {
        self.inner.local_addr()
    }
    fn remote_addr(&self) -> Option<SocketAddr> {
        self.inner.remote_addr()
    }
    async fn close(&self) -> Result<(), webrtc_util::Error> {
        self.inner.close().await
    }
    fn as_any(&self) -> &(dyn Any + Send + Sync) {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Vec<u8> {
        let mut p = vec![0; 20];
        p[1] = 3;
        p[4..8].copy_from_slice(&[0x21, 0x12, 0xa4, 0x42]);
        p
    }

    #[test]
    fn admission_drops_irrelevant_and_malformed_packets() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        let ip = "1.1.1.1".parse().unwrap();
        for kind in [0x0103u16, 0x0113, 0x0017] {
            let mut packet = request();
            packet[..2].copy_from_slice(&kind.to_be_bytes());
            assert!(!limiter.allow(&packet, ip, Duration::ZERO));
        }
        assert!(!limiter.allow(&[0x40, 0, 0, 9], ip, Duration::ZERO));
        let mut truncated = request();
        truncated[3] = 4;
        assert!(!limiter.allow(&truncated, ip, Duration::ZERO));
        assert!(!limiter.allow(b"garbage", ip, Duration::ZERO));
    }

    #[test]
    fn binding_has_a_separate_budget_from_nonce_producing_requests() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        let ip = "1.1.1.1".parse().unwrap();
        let mut binding = request();
        binding[1] = 1;
        for _ in 0..40 {
            assert!(limiter.allow(&binding, ip, Duration::ZERO));
        }
        assert!(!limiter.allow(&binding, ip, Duration::ZERO));
        for _ in 0..12 {
            assert!(limiter.allow(&request(), ip, Duration::ZERO));
        }
        assert!(!limiter.allow(&request(), ip, Duration::ZERO));
        assert!(limiter.allow(&binding, ip, Duration::from_millis(100)));
        assert!(!limiter.allow(&binding, ip, Duration::from_millis(100)));
    }

    #[test]
    fn admission_hour_ceiling() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        let mut accepted = 0;
        for tick in 0..=36_000 {
            let now = Duration::from_millis(tick * 100);
            for host in 1..=50 {
                accepted += usize::from(limiter.allow(
                    &request(),
                    IpAddr::V4(Ipv4Addr::new(1, 1, 1, host)),
                    now,
                ));
            }
        }
        assert!(accepted <= 18_040, "{accepted}");
        assert!(accepted >= 18_000, "{accepted}");
    }

    #[test]
    fn admission_sources_and_idle_cleanup() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        let a = "1.1.1.1".parse().unwrap();
        let b = "1.1.1.2".parse().unwrap();
        for _ in 0..12 {
            assert!(limiter.allow(&request(), a, Duration::ZERO));
        }
        assert!(!limiter.allow(&request(), a, Duration::ZERO));
        assert!(limiter.allow(&request(), b, Duration::ZERO));
        for i in 0..2000u32 {
            limiter.allow(
                &request(),
                IpAddr::V4(Ipv4Addr::from(i)),
                Duration::from_secs(u64::from(i)),
            );
            assert!(limiter.sources.len() <= 1024);
        }
        limiter.allow(&request(), b, Duration::from_secs(4000));
        assert_eq!(limiter.sources.len(), 1);
    }

    #[test]
    fn admission_full_table_does_not_evict_debt() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        for i in 0..2000u32 {
            limiter.allow(&request(), IpAddr::V4(Ipv4Addr::from(i)), Duration::ZERO);
        }
        assert_eq!(limiter.sources.len(), 1024);
        assert!(!limiter.allow(
            &request(),
            "8.8.8.8".parse().unwrap(),
            Duration::from_secs(1)
        ));
        assert_eq!(limiter.sources.len(), 1024);
        assert!(limiter.allow(
            &request(),
            "8.8.8.8".parse().unwrap(),
            Duration::from_secs(60)
        ));
        assert_eq!(limiter.sources.len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn consecutive_rejections_cool_down_then_resume_data() {
        let (receiver, sender) = webrtc_util::conn::conn_pipe::pipe();
        let conn = AdmissionConn::new(Arc::new(receiver));
        let mut buf = [0; 100];
        let receiving = conn.recv_from(&mut buf);
        tokio::pin!(receiving);
        for _ in 0..64 {
            sender.send(b"garbage").await.unwrap();
            assert!(futures_util::poll!(receiving.as_mut()).is_pending());
        }
        let data = [0x40, 0, 0, 1, 7];
        sender.send(&data).await.unwrap();
        assert!(
            futures_util::poll!(receiving.as_mut()).is_pending(),
            "a reject-only burst must pause even when more packets are ready"
        );
        tokio::time::advance(Duration::from_millis(2)).await;
        assert_eq!(receiving.await.unwrap().0, data.len());
    }

    #[tokio::test(start_paused = true)]
    async fn admitted_data_does_not_wait_for_a_cooldown() {
        let (receiver, sender) = webrtc_util::conn::conn_pipe::pipe();
        let conn = AdmissionConn::new(Arc::new(receiver));
        let mut buf = [0; 100];
        let data = [0x40, 0, 0, 1, 7];
        let start = tokio::time::Instant::now();
        for _ in 0..100 {
            sender.send(&data).await.unwrap();
            let (n, _) = conn.recv_from(&mut buf).await.unwrap();
            assert_eq!(&buf[..n], &data);
        }
        assert_eq!(start.elapsed(), Duration::ZERO);
    }

    #[tokio::test]
    async fn listener_drops_excess_then_delivers_data() {
        let socket = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let conn = AdmissionConn::new(socket.clone());
        let sender = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let target = conn.local_addr().unwrap();
        // Exhaust the global budget deterministically, without timing-sensitive bursts.
        {
            let mut state = conn.admission.lock().unwrap();
            state.global.credit = 0;
            state.global.updated = Duration::from_secs(3600);
        }
        sender.send_to(&request(), target).await.unwrap();
        let mut indication = request();
        indication[1] = 0x16;
        sender.send_to(&indication, target).await.unwrap();
        let mut buf = [0; 100];
        let (n, source) = tokio::time::timeout(Duration::from_secs(1), conn.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&buf[..n], indication);
        assert_eq!(source, sender.local_addr().unwrap());
        assert_eq!(conn.remote_addr(), socket.remote_addr());
        conn.send_to(b"reply", source).await.unwrap();
        let n = sender.recv(&mut buf).await.unwrap();
        assert_eq!(&buf[..n], b"reply");
    }

    #[test]
    fn admission_classification_and_data_bypass() {
        let mut limiter = RequestAdmission::new(Duration::ZERO);
        let ip = "1.1.1.1".parse().unwrap();
        let mut p = request();
        // Even a request carrying MESSAGE-INTEGRITY gets no exemption.
        p[2..4].copy_from_slice(&24u16.to_be_bytes());
        p.extend_from_slice(&[0, 8, 0, 20]);
        p.extend_from_slice(&[0; 20]);
        for _ in 0..12 {
            assert!(limiter.allow(&p, ip, Duration::ZERO));
        }
        assert!(!limiter.allow(&p, ip, Duration::ZERO));
        p[..2].copy_from_slice(&0x0016u16.to_be_bytes());
        for _ in 0..10_000 {
            assert!(limiter.allow(&p, ip, Duration::ZERO));
            assert!(limiter.allow(&[0x40, 0, 0, 1, 7], ip, Duration::ZERO));
            assert!(limiter.allow(&[0x40, 0, 0, 1, 7, 0, 0, 0], ip, Duration::ZERO));
        }
        assert!(limiter.allow(&[0x40, 0, 0, 0], ip, Duration::ZERO));
        assert!(!limiter.allow(&request(), ip, Duration::ZERO));
    }

    #[test]
    fn denies_special_use_and_all_ipv6() {
        for ip in [
            "0.1.2.3",
            "10.0.0.1",
            "100.64.0.1",
            "100.127.255.255",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "192.0.0.9",
            "192.0.2.1",
            "192.88.99.1",
            "198.18.0.1",
            "198.19.255.255",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "239.255.255.255",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "fc00::1",
            "fe80::1",
            "2001:4860::1",
        ] {
            assert!(!is_global_destination(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn allows_global_and_boundary_addresses() {
        for ip in [
            "1.1.1.1",
            "8.8.8.8",
            "100.63.255.255",
            "100.128.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "198.17.255.255",
            "198.20.0.0",
            "223.255.255.255",
        ] {
            assert!(is_global_destination(ip.parse().unwrap()), "{ip}");
        }
    }

    #[tokio::test]
    async fn blocks_send_to_but_explicit_override_allows_lan() {
        let receiver = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let target = receiver.local_addr().unwrap();
        let mut conn = FilteredConn {
            inner: Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap()),
            allow_private_peers: false,
        };
        assert!(conn.send_to(b"test", target).await.is_err());
        assert!(conn.connect(target).await.is_err());
        assert!(conn.send(b"test").await.is_err());
        conn.allow_private_peers = true;
        assert_eq!(conn.send_to(b"test", target).await.unwrap(), 4);
        let mut buf = [0; 4];
        let (n, _) = tokio::time::timeout(Duration::from_secs(1), receiver.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&buf[..n], b"test");
    }
}
