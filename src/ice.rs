//! External TURN configuration and credentials. Mochi never listens for or
//! forwards TURN traffic. Only paired browsers receive the ICE server settings.
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, ensure};
use axum::http::uri::Authority;
use base64::{Engine, engine::general_purpose::STANDARD};
use clap::Args;
use hmac::{Hmac, Mac};
use sha1::Sha1;

const CREDENTIAL_LIFETIME: Duration = Duration::from_secs(15 * 60);

#[derive(Args, Default)]
pub struct TurnOptions {
    /// External TURN URLs. Repeat or comma-separate; supports turn: and turns:.
    #[arg(long = "turn-url", env = "MOCHI_TURN_URL", value_delimiter = ',')]
    pub urls: Vec<String>,
    /// Coturn-compatible shared secret for temporary credentials (prefer the environment).
    #[arg(
        long = "turn-secret",
        env = "MOCHI_TURN_SECRET",
        hide_env_values = true
    )]
    pub secret: Option<String>,
}

// Deliberately not Debug: the shared secret must never reach logs or browsers.
pub struct TurnConfig {
    urls: Vec<String>,
    secret: String,
}

impl TurnOptions {
    pub fn build(self) -> Result<Option<TurnConfig>> {
        if self.urls.is_empty() {
            ensure!(
                self.secret.is_none(),
                "TURN credentials require at least one --turn-url"
            );
            return Ok(None);
        }
        for url in &self.urls {
            ensure!(
                valid_turn_url(url),
                "Invalid --turn-url: expected turn:host[:port][?transport=udp|tcp] or turns:host[:port][?transport=tcp], without embedded credentials"
            );
        }
        let secret = self
            .secret
            .context("--turn-url requires --turn-secret or MOCHI_TURN_SECRET")?;
        ensure!(!secret.trim().is_empty(), "--turn-secret must not be empty");
        Ok(Some(TurnConfig {
            urls: self.urls,
            secret,
        }))
    }
}

fn valid_turn_url(url: &str) -> bool {
    let (address, tls) = if let Some(address) = url.strip_prefix("turn:") {
        (address, false)
    } else if let Some(address) = url.strip_prefix("turns:") {
        (address, true)
    } else {
        return false;
    };
    let (host, transport) = address
        .split_once('?')
        .map_or((address, None), |(host, query)| (host, Some(query)));
    match transport {
        None | Some("transport=tcp") => {}
        Some("transport=udp") if !tls => {}
        _ => return false,
    }
    if host.contains('@') || host.ends_with(':') {
        return false;
    }
    let Ok(authority) = host.parse::<Authority>() else {
        return false;
    };
    let hostname = authority.host();
    let valid_host = if let Some(ip) = hostname
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
    {
        ip.parse::<std::net::Ipv6Addr>().is_ok()
    } else {
        !hostname.is_empty()
            && hostname
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    };
    valid_host && (hostname == host || authority.port_u16().is_some_and(|port| port != 0))
}

impl TurnConfig {
    pub fn ice_server(&self) -> Result<serde_json::Value> {
        let expires = SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .checked_add(CREDENTIAL_LIFETIME)
            .context("TURN credential expiry overflow")?
            .as_secs();
        // A distinct username per issuance keeps coturn's per-user allocation
        // quota from grouping every visitor who paired in the same second.
        let username = format!("{expires}:{:032x}", rand::random::<u128>());
        let credential = sign_username(&self.secret, &username);
        Ok(serde_json::json!({
            "urls": self.urls,
            "username": username,
            "credential": credential,
            "credentialType": "password"
        }))
    }
}

fn sign_username(secret: &str, username: &str) -> String {
    let mut mac =
        Hmac::<Sha1>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(username.as_bytes());
    STANDARD.encode(mac.finalize().into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared() -> TurnOptions {
        TurnOptions {
            urls: vec![
                "turn:relay.example.com:3478?transport=udp".into(),
                "turns:relay.example.com:443?transport=tcp".into(),
            ],
            secret: Some("test-shared-secret".into()),
        }
    }

    #[test]
    fn turn_is_optional_but_partial_or_empty_configuration_fails() {
        assert!(TurnOptions::default().build().unwrap().is_none());
        for options in [
            TurnOptions {
                urls: vec![],
                ..shared()
            },
            TurnOptions {
                secret: None,
                ..shared()
            },
            TurnOptions {
                secret: Some(" ".into()),
                ..shared()
            },
        ] {
            assert!(options.build().is_err());
        }
    }

    #[test]
    fn accepts_turn_transports_and_ipv6_but_rejects_invalid_urls_without_echoing_secrets() {
        for url in [
            "turn:localhost",
            "turn:127.0.0.1:3478?transport=udp",
            "turn:relay.example.com?transport=tcp",
            "turns:relay.example.com",
            "turns:[2001:db8::1]:5349?transport=tcp",
        ] {
            assert!(valid_turn_url(url), "{url}");
        }
        for url in [
            "",
            "stun:example.com",
            "https://example.com",
            "turn://example.com",
            "turn:",
            "turn:example.com/",
            "turn:example.com#fragment",
            "turn:user:password@example.com",
            "turn:example.com:",
            "turn:example.com:0",
            "turn:example.com:65536",
            "turn:example.com:abc",
            "turn:example.com?transport=tls",
            "turn:example.com?transport=udp&x=1",
            "turns:example.com?transport=udp",
            "turn:bad host",
            "turn:[invalid]:3478",
            "turn:2001:db8::1",
        ] {
            let options = TurnOptions {
                urls: vec![url.into()],
                ..shared()
            };
            let error = options.build().err().expect(url).to_string();
            assert!(!error.contains("test-shared-secret"));
            assert!(!error.contains("user:password"));
        }
    }

    #[test]
    fn shared_secret_issues_unique_short_lived_credentials_not_the_secret() {
        let config = shared().build().unwrap().unwrap();
        let before = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let first = config.ice_server().unwrap();
        let second = config.ice_server().unwrap();
        let username = first["username"].as_str().unwrap();
        let (expires, identity) = username.split_once(':').unwrap();
        let expires = expires.parse::<u64>().unwrap();
        let after = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        assert!((before + 900..=after + 900).contains(&expires));
        assert_eq!(identity.len(), 32);
        assert_ne!(first["username"], second["username"]);
        assert_eq!(
            first["credential"],
            sign_username("test-shared-secret", username)
        );
        assert_eq!(first["urls"], serde_json::json!(shared().urls));
        assert_eq!(first["credentialType"], "password");
        assert!(!first.to_string().contains("test-shared-secret"));
    }

    #[test]
    fn signing_matches_rfc2202_hmac_sha1_vector_in_base64() {
        assert_eq!(
            sign_username("Jefe", "what do ya want for nothing?"),
            "7/zfauXrL6LSdBbV8YTfnCWafHk="
        );
    }
}
