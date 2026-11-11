//! Small, bounded admission budgets. Callers provide monotonic time for deterministic tests.
use std::{collections::HashMap, net::IpAddr, time::Duration};

const UNIT: u128 = 1_000_000_000;
const IDLE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy)]
pub struct Quota {
    pub rate: u64,
    pub burst: u64,
}

pub struct Bucket {
    quota: Quota,
    credit: u128,
    updated: Duration,
}

impl Bucket {
    pub fn new(quota: Quota, now: Duration) -> Self {
        assert!(quota.rate > 0 && quota.burst > 0);
        Self {
            quota,
            credit: u128::from(quota.burst) * UNIT,
            updated: now,
        }
    }

    fn refill(&mut self, now: Duration) {
        self.credit = (self.credit
            + now.saturating_sub(self.updated).as_nanos() * u128::from(self.quota.rate))
        .min(u128::from(self.quota.burst) * UNIT);
        self.updated = self.updated.max(now);
    }

    pub fn allow(&mut self, now: Duration) -> bool {
        self.refill(now);
        if self.credit < UNIT {
            return false;
        }
        self.credit -= UNIT;
        true
    }
}

pub struct IpLimiter {
    quota: Quota,
    global: Bucket,
    sources: HashMap<IpAddr, Bucket>,
    capacity: usize,
    cleaned: Duration,
}

impl IpLimiter {
    pub fn new(quota: Quota, global: Quota, capacity: usize) -> Self {
        // Idle eviction must never reset outstanding debt.
        assert!(quota.burst <= quota.rate * IDLE.as_secs());
        Self {
            quota,
            global: Bucket::new(global, Duration::ZERO),
            sources: HashMap::new(),
            capacity,
            cleaned: Duration::ZERO,
        }
    }

    /// Seconds to wait on rejection; table saturation uses the conservative idle period.
    pub fn allow(&mut self, ip: IpAddr, now: Duration) -> Result<(), u64> {
        if now.saturating_sub(self.cleaned) >= IDLE {
            self.sources
                .retain(|_, bucket| now.saturating_sub(bucket.updated) < IDLE);
            self.cleaned = now;
        }
        self.global.refill(now);
        if self.global.credit < UNIT {
            return Err(1);
        }
        if !self.sources.contains_key(&ip) && self.sources.len() >= self.capacity {
            return Err(IDLE.as_secs());
        }
        let source = self
            .sources
            .entry(ip)
            .or_insert_with(|| Bucket::new(self.quota, now));
        if !source.allow(now) {
            return Err(1);
        }
        self.global.credit -= UNIT;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_burst_and_fractional_refill() {
        let mut bucket = Bucket::new(Quota { rate: 2, burst: 3 }, Duration::ZERO);
        for _ in 0..3 {
            assert!(bucket.allow(Duration::ZERO));
        }
        assert!(!bucket.allow(Duration::ZERO));
        assert!(!bucket.allow(Duration::from_millis(499)));
        assert!(bucket.allow(Duration::from_millis(500)));
        assert!(!bucket.allow(Duration::from_millis(500)));
        for _ in 0..3 {
            assert!(bucket.allow(Duration::from_secs(100)));
        }
        assert!(!bucket.allow(Duration::from_secs(100)));
    }

    #[test]
    fn isolated_sources_share_a_global_ceiling() {
        let mut limiter =
            IpLimiter::new(Quota { rate: 1, burst: 2 }, Quota { rate: 2, burst: 3 }, 10);
        let a = "192.0.2.1".parse().unwrap();
        let b = "192.0.2.2".parse().unwrap();
        assert!(limiter.allow(a, Duration::ZERO).is_ok());
        assert!(limiter.allow(a, Duration::ZERO).is_ok());
        for _ in 0..20 {
            assert_eq!(limiter.allow(a, Duration::ZERO), Err(1));
        }
        assert!(limiter.allow(b, Duration::ZERO).is_ok());
        assert_eq!(limiter.allow(b, Duration::ZERO), Err(1));
        assert!(limiter.allow(b, Duration::from_millis(500)).is_ok());
    }

    #[test]
    fn full_table_preserves_debt_and_expires_idle_sources() {
        let mut limiter = IpLimiter::new(
            Quota { rate: 1, burst: 2 },
            Quota {
                rate: 100,
                burst: 100,
            },
            1,
        );
        let a = "192.0.2.1".parse().unwrap();
        let b = "192.0.2.2".parse().unwrap();
        for _ in 0..2 {
            assert!(limiter.allow(a, Duration::ZERO).is_ok());
        }
        assert_eq!(limiter.allow(b, Duration::ZERO), Err(60));
        assert_eq!(limiter.allow(a, Duration::ZERO), Err(1));
        assert_eq!(limiter.sources.len(), 1);
        assert!(limiter.allow(b, Duration::from_secs(60)).is_ok());
        assert_eq!(limiter.sources.len(), 1);
    }

    #[test]
    fn global_exhaustion_does_not_fill_the_source_table() {
        let mut limiter =
            IpLimiter::new(Quota { rate: 1, burst: 1 }, Quota { rate: 1, burst: 1 }, 10);
        for host in 1..=200 {
            let _ = limiter.allow(IpAddr::from([192, 0, 2, host]), Duration::ZERO);
        }
        assert_eq!(limiter.sources.len(), 1);
    }
}
