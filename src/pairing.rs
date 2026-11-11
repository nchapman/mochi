use std::{
    collections::HashMap,
    net::IpAddr,
    time::{Duration, Instant},
};

use rand::Rng;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

pub const CODE_TTL: Duration = Duration::from_secs(600);
const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MAX_SESSIONS: usize = 2048;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ClientMessage {
    Rename { name: String },
    Join { code: String },
    Signal { signal: Signal },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Signal {
    Description {
        sdp: String,
        #[serde(rename = "type")]
        description_type: DescriptionType,
    },
    Candidate {
        candidate: String,
        #[serde(rename = "sdpMid")]
        sdp_mid: Option<String>,
        #[serde(rename = "sdpMLineIndex")]
        sdp_mline_index: Option<u16>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DescriptionType {
    Offer,
    Answer,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Welcome {
        name: String,
        code: String,
        expires_in: u64,
    },
    Paired {
        name: String,
        initiator: bool,
    },
    Signal {
        signal: Signal,
    },
    Renamed {
        name: String,
    },
    PeerRenamed {
        name: String,
    },
    PeerLeft,
    Expired,
    Error {
        message: String,
    },
}

struct Session {
    name: String,
    code: Option<String>,
    created: Instant,
    peer: Option<u64>,
    ip: IpAddr,
    tx: mpsc::Sender<ServerMessage>,
}

#[derive(Default)]
pub struct Lobby {
    sessions: HashMap<u64, Session>,
    codes: HashMap<String, u64>,
    attempts: HashMap<IpAddr, (Instant, u8)>,
    next_id: u64,
}

impl Lobby {
    pub fn register(
        &mut self,
        ip: IpAddr,
        tx: mpsc::Sender<ServerMessage>,
        now: Instant,
    ) -> Result<u64, &'static str> {
        if self.sessions.len() >= MAX_SESSIONS
            || self.sessions.values().filter(|s| s.ip == ip).count() >= 32
        {
            return Err("Too many connected devices. Try again shortly.");
        }
        let mut rng = rand::rng();
        let code = loop {
            let code: String = (0..10)
                .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
                .collect();
            if !self.codes.contains_key(&code) {
                break code;
            }
        };
        let name = crate::names::random_name();
        self.next_id += 1;
        let id = self.next_id;
        tx.try_send(ServerMessage::Welcome {
            name: name.clone(),
            code: code.clone(),
            expires_in: CODE_TTL.as_secs(),
        })
        .map_err(|_| "Connection unavailable")?;
        self.codes.insert(code.clone(), id);
        self.sessions.insert(
            id,
            Session {
                name,
                code: Some(code),
                created: now,
                peer: None,
                ip,
                tx,
            },
        );
        Ok(id)
    }

    pub fn handle(
        &mut self,
        id: u64,
        message: ClientMessage,
        now: Instant,
    ) -> Result<(), &'static str> {
        match message {
            ClientMessage::Rename { name } => self.rename(id, name),
            ClientMessage::Join { code } => self.join(id, &code, now),
            ClientMessage::Signal { signal } => {
                let peer = self
                    .sessions
                    .get(&id)
                    .and_then(|s| s.peer)
                    .ok_or("Pair with a device first.")?;
                if !self.send(peer, ServerMessage::Signal { signal }) {
                    self.remove(peer);
                    return Err("Your friend's connection was interrupted.");
                }
                Ok(())
            }
        }
    }

    fn rename(&mut self, id: u64, name: String) -> Result<(), &'static str> {
        if !crate::names::valid_name(&name) {
            return Err("Choose a name from Mochi's name pool.");
        }
        let session = self.sessions.get_mut(&id).ok_or("Connection expired.")?;
        session.name = name.clone();
        let peer = session.peer;
        // Names are cosmetic: renaming never changes codes, expiry, or trust.
        if !self.send(id, ServerMessage::Renamed { name: name.clone() }) {
            self.remove(id);
            return Err("Connection interrupted. Start a new drop.");
        }
        if let Some(peer) = peer
            && !self.send(peer, ServerMessage::PeerRenamed { name })
        {
            self.remove(peer);
            return Err("Your friend's connection was interrupted.");
        }
        Ok(())
    }

    fn join(&mut self, id: u64, code: &str, now: Instant) -> Result<(), &'static str> {
        let session = self.sessions.get(&id).ok_or("Connection expired.")?;
        if session.peer.is_some() {
            return Err("Already paired. Start a new drop to switch devices.");
        }
        self.attempts
            .retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(60));
        let attempt = self.attempts.entry(session.ip).or_insert((now, 0));
        if attempt.1 >= 10 {
            return Err("Too many guesses. Give it a minute, then try again.");
        }
        attempt.1 += 1;
        let code = code.replace(['-', ' '], "").to_ascii_uppercase();
        let peer = self
            .codes
            .get(&code)
            .copied()
            .ok_or("That code isn't available. Check it and try again.")?;
        if peer == id {
            return Err("That's your code! Enter the code on your other device.");
        }
        let other = &self.sessions[&peer];
        if now.duration_since(other.created) >= CODE_TTL
            || now.duration_since(session.created) >= CODE_TTL
        {
            return Err("This code has expired. Start a new drop.");
        }
        let my_name = session.name.clone();
        let their_name = other.name.clone();
        // Invalidate both codes atomically: a code can pair exactly two devices, once.
        for (a, b) in [(id, peer), (peer, id)] {
            let s = self.sessions.get_mut(&a).unwrap();
            if let Some(code) = s.code.take() {
                self.codes.remove(&code);
            }
            s.peer = Some(b);
        }
        let host_ok = self.send(
            peer,
            ServerMessage::Paired {
                name: my_name,
                initiator: false,
            },
        );
        let guest_ok = self.send(
            id,
            ServerMessage::Paired {
                name: their_name,
                initiator: true,
            },
        );
        if !host_ok || !guest_ok {
            self.remove(peer);
            self.remove(id);
            return Err("Connection interrupted. Start a new drop.");
        }
        Ok(())
    }

    pub fn send(&self, id: u64, message: ServerMessage) -> bool {
        self.sessions
            .get(&id)
            .is_some_and(|s| s.tx.try_send(message).is_ok())
    }

    pub fn remove(&mut self, id: u64) {
        if let Some(s) = self.sessions.remove(&id) {
            if let Some(code) = s.code {
                self.codes.remove(&code);
            }
            if let Some(peer) = s.peer.and_then(|id| self.sessions.get_mut(&id)) {
                peer.peer = None;
                let _ = peer.tx.try_send(ServerMessage::PeerLeft);
            }
        }
    }

    pub fn expire(&mut self, now: Instant) {
        let expired: Vec<_> = self
            .sessions
            .iter()
            .filter(|(_, s)| s.code.is_some() && now.duration_since(s.created) >= CODE_TTL)
            .map(|(&id, _)| id)
            .collect();
        for id in expired {
            self.send(id, ServerMessage::Expired);
            self.remove(id);
        }
        self.attempts
            .retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(60));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(lobby: &mut Lobby, now: Instant) -> (u64, String, mpsc::Receiver<ServerMessage>) {
        let (tx, mut rx) = mpsc::channel(64);
        let id = lobby
            .register("127.0.0.1".parse().unwrap(), tx, now)
            .unwrap();
        let ServerMessage::Welcome { code, .. } = rx.try_recv().unwrap() else {
            panic!()
        };
        (id, code, rx)
    }

    #[test]
    fn pairs_once_and_only_relays_to_partner() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, mut arx) = device(&mut lobby, now);
        let (b, bcode, mut brx) = device(&mut lobby, now);
        let (c, _, mut crx) = device(&mut lobby, now);
        lobby.join(b, &code.to_lowercase(), now).unwrap();
        assert!(matches!(
            arx.try_recv().unwrap(),
            ServerMessage::Paired {
                initiator: false,
                ..
            }
        ));
        assert!(matches!(
            brx.try_recv().unwrap(),
            ServerMessage::Paired {
                initiator: true,
                ..
            }
        ));
        assert!(lobby.join(c, &code, now).is_err());
        assert!(lobby.join(c, &bcode, now).is_err());
        let signal = Signal::Description {
            sdp: "test".into(),
            description_type: DescriptionType::Offer,
        };
        assert!(
            lobby
                .handle(
                    c,
                    ClientMessage::Signal {
                        signal: signal.clone()
                    },
                    now
                )
                .is_err()
        );
        lobby
            .handle(a, ClientMessage::Signal { signal }, now)
            .unwrap();
        assert!(matches!(
            brx.try_recv().unwrap(),
            ServerMessage::Signal { .. }
        ));
        assert!(crx.try_recv().is_err());
        lobby.remove(a);
        assert!(matches!(brx.try_recv().unwrap(), ServerMessage::PeerLeft));
        assert!(!lobby.codes.is_empty()); // the third device is still waiting
        assert!(!lobby.codes.contains_key(&code));
    }

    #[test]
    fn renaming_is_cosmetic_and_keeps_code_expiry_and_guess_limits() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, mut rx) = device(&mut lobby, now);
        for _ in 0..10 {
            assert!(lobby.join(a, "wrong", now).is_err());
        }
        lobby
            .handle(
                a,
                ClientMessage::Rename {
                    name: "Toasty Ladybug".into(),
                },
                now,
            )
            .unwrap();
        assert!(
            matches!(rx.try_recv().unwrap(), ServerMessage::Renamed { name } if name == "Toasty Ladybug")
        );
        assert_eq!(lobby.sessions[&a].code.as_deref(), Some(code.as_str()));
        assert!(
            lobby
                .join(a, "wrong", now)
                .unwrap_err()
                .contains("Too many guesses")
        );
        lobby.expire(now + CODE_TTL);
        assert!(matches!(rx.try_recv().unwrap(), ServerMessage::Expired));
    }

    #[test]
    fn restored_names_reach_the_peer_and_live_changes_only_reach_that_pair() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, mut arx) = device(&mut lobby, now);
        let (b, _, mut brx) = device(&mut lobby, now);
        let (c, _, mut crx) = device(&mut lobby, now);
        lobby
            .handle(
                a,
                ClientMessage::Rename {
                    name: "Sleepy Otter".into(),
                },
                now,
            )
            .unwrap();
        arx.try_recv().unwrap();
        lobby.join(b, &code, now).unwrap();
        arx.try_recv().unwrap();
        assert!(
            matches!(brx.try_recv().unwrap(), ServerMessage::Paired { name, .. } if name == "Sleepy Otter")
        );
        lobby
            .handle(
                a,
                ClientMessage::Rename {
                    name: "Toasty Ladybug".into(),
                },
                now,
            )
            .unwrap();
        assert!(
            matches!(arx.try_recv().unwrap(), ServerMessage::Renamed { name } if name == "Toasty Ladybug")
        );
        assert!(
            matches!(brx.try_recv().unwrap(), ServerMessage::PeerRenamed { name } if name == "Toasty Ladybug")
        );
        assert!(crx.try_recv().is_err());
        assert!(lobby.join(c, &code, now).is_err());
        assert_eq!(lobby.sessions[&a].peer, Some(b));
    }

    #[test]
    fn invalid_names_do_not_change_the_session_or_notify_the_peer() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, mut arx) = device(&mut lobby, now);
        let (b, _, mut brx) = device(&mut lobby, now);
        lobby.join(b, &code, now).unwrap();
        arx.try_recv().unwrap();
        brx.try_recv().unwrap();
        let original = lobby.sessions[&a].name.clone();
        assert!(
            lobby
                .handle(
                    a,
                    ClientMessage::Rename {
                        name: "Verified Admin".into()
                    },
                    now
                )
                .is_err()
        );
        assert_eq!(lobby.sessions[&a].name, original);
        assert!(arx.try_recv().is_err());
        assert!(brx.try_recv().is_err());
    }

    #[test]
    fn rejects_self_and_expired_codes() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, mut rx) = device(&mut lobby, now);
        assert!(lobby.join(a, &code, now).unwrap_err().contains("your code"));
        let (b, _, _) = device(&mut lobby, now);
        assert!(lobby.join(b, &code, now + CODE_TTL).is_err());
        lobby.expire(now + CODE_TTL);
        assert!(matches!(rx.try_recv().unwrap(), ServerMessage::Expired));
        assert!(lobby.sessions.is_empty());
        assert!(lobby.codes.is_empty());
    }

    #[test]
    fn consumed_code_does_not_expire_after_signaling_partner_leaves() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, _arx) = device(&mut lobby, now);
        let (b, _, mut brx) = device(&mut lobby, now);
        lobby.join(b, &code, now).unwrap();
        brx.try_recv().unwrap();
        lobby.remove(a);
        assert!(matches!(brx.try_recv().unwrap(), ServerMessage::PeerLeft));
        lobby.expire(now + CODE_TTL);
        assert!(brx.try_recv().is_err());
        assert!(lobby.sessions.contains_key(&b));
    }

    #[test]
    fn rate_limit_survives_reconnect_and_resets() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, _, _rx) = device(&mut lobby, now);
        for _ in 0..10 {
            assert!(
                lobby
                    .join(a, "wrong", now)
                    .unwrap_err()
                    .contains("isn't available")
            );
        }
        lobby.remove(a);
        let (b, _, _rx) = device(&mut lobby, now);
        assert!(
            lobby
                .join(b, "wrong", now)
                .unwrap_err()
                .contains("Too many guesses")
        );
        assert!(
            lobby
                .join(b, "wrong", now + Duration::from_secs(61))
                .unwrap_err()
                .contains("isn't available")
        );
    }

    #[test]
    fn slow_peer_cannot_stall_lobby() {
        let mut lobby = Lobby::default();
        let now = Instant::now();
        let (a, code, _rx) = device(&mut lobby, now);
        let (b, _, _rx2) = device(&mut lobby, now);
        lobby.join(b, &code, now).unwrap();
        for _ in 0..64 {
            lobby.send(a, ServerMessage::PeerLeft);
        }
        let result = lobby.handle(
            b,
            ClientMessage::Signal {
                signal: Signal::Description {
                    sdp: "test".into(),
                    description_type: DescriptionType::Offer,
                },
            },
            now,
        );
        assert!(result.is_err());
        assert!(!lobby.sessions.contains_key(&a));
    }
}
