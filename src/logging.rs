//! TURN logs malformed/unauthorized UDP data per packet. Bound the log
//! volume without imposing a packet/byte quota on legitimate file transfers.
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use tracing::{Event, Metadata, Subscriber};
use tracing_log::NormalizeEvent;
use tracing_subscriber::{
    EnvFilter, Layer,
    layer::{Context, Filter, SubscriberExt},
    util::SubscriberInitExt,
};

use crate::rate_limit::{Bucket, Quota};

pub fn init() {
    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| "mochi=info,turn=error".into()))
        .with(tracing_subscriber::fmt::layer().with_filter(TurnLogs::new(Instant::now())))
        .init();
}

struct TurnLogs {
    epoch: Instant,
    bucket: Mutex<Bucket>,
}

impl TurnLogs {
    fn new(epoch: Instant) -> Self {
        Self {
            epoch,
            bucket: Mutex::new(Bucket::new(Quota { rate: 2, burst: 10 }, Duration::ZERO)),
        }
    }
}

impl<S: Subscriber> Filter<S> for TurnLogs {
    fn enabled(&self, _: &Metadata<'_>, _: &Context<'_, S>) -> bool {
        true
    }

    fn event_enabled(&self, event: &Event<'_>, _: &Context<'_, S>) -> bool {
        // log::error! uses bridge metadata whose target is "log". Normalize it
        // before matching, and charge only actual events, not cached callsites.
        let normalized = event.normalized_metadata();
        let metadata = normalized.as_ref().unwrap_or_else(|| event.metadata());
        if metadata.target() == "turn" || metadata.target().starts_with("turn::") {
            self.bucket
                .lock()
                .unwrap()
                .allow(Instant::now().saturating_duration_since(self.epoch))
        } else {
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{self, Write},
        sync::Arc,
    };

    #[derive(Clone)]
    struct Capture(Arc<Mutex<Vec<u8>>>);
    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn caps_native_and_bridged_turn_logs_without_hiding_application_errors() {
        for env in ["mochi=info,turn=error", "trace", "error"] {
            let output = Capture(Arc::default());
            let writer = output.clone();
            // Hold elapsed time at zero, so no wall-clock scheduling can refill tokens.
            let filter = TurnLogs::new(Instant::now() + Duration::from_secs(3600));
            let subscriber = tracing_subscriber::registry()
                .with(EnvFilter::new(env))
                .with(
                    tracing_subscriber::fmt::layer()
                        .without_time()
                        .with_ansi(false)
                        .with_writer(move || writer.clone())
                        .with_filter(filter),
                );
            tracing::subscriber::with_default(subscriber, || {
                for _ in 0..50 {
                    tracing_log::format_trace(
                        &log::Record::builder()
                            .args(format_args!("bridged TURN failure"))
                            .level(log::Level::Error)
                            .target("turn::server")
                            .build(),
                    )
                    .unwrap();
                }
                for _ in 0..50 {
                    tracing::error!(target: "turn::server", "native TURN failure");
                }
                for level in [
                    log::Level::Warn,
                    log::Level::Info,
                    log::Level::Debug,
                    log::Level::Trace,
                ] {
                    tracing_log::format_trace(
                        &log::Record::builder()
                            .args(format_args!("verbose TURN event"))
                            .level(level)
                            .target("turn::allocation")
                            .build(),
                    )
                    .unwrap();
                }
                for _ in 0..5 {
                    tracing_log::format_trace(
                        &log::Record::builder()
                            .args(format_args!("application failure"))
                            .level(log::Level::Error)
                            .target("mochi")
                            .build(),
                    )
                    .unwrap();
                }
            });
            let text = String::from_utf8(output.0.lock().unwrap().clone()).unwrap();
            assert_eq!(
                text.matches("bridged TURN failure").count(),
                10,
                "{env}: {text}"
            );
            assert!(!text.contains("native TURN failure"));
            assert!(!text.contains("verbose TURN event"));
            assert_eq!(text.matches("application failure").count(), 5);
        }
    }
}
