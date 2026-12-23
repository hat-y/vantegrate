//! In-memory login rate limiting (S18). No HTTP, no SQL; the clock is passed in, so every rule is
//! deterministic under test.
//!
//! * Per client IP: at most `ip_max_attempts` login attempts per `ip_window`, counting every
//!   attempt (successful or not). A successful login does NOT reset this window.
//! * Per email + tenant: at most `email_max_failures` failed logins per `email_window`. Once the
//!   budget is spent, further attempts are refused **before** the password is checked (so the
//!   correct password does not get through either) until the window ends. A successful login
//!   clears the failure counter of that email+tenant: the legitimate owner who mistyped a few
//!   times is not locked out by their own earlier typos. An attacker cannot abuse this, because
//!   a success needs the right password. The trade-off is that anybody can lock an account for
//!   one window by failing on purpose (documented in ADR-0001 D15). The slot is reserved under
//!   the lock before the password is verified (`reserve_account`), so N parallel wrong-password
//!   attempts spend at most `email_max_failures` slots.
//!
//! Both windows are fixed windows that start at the first event of a key. State is process-local
//! and bounded: a map never holds more than `max_entries` keys (expired entries go first, then the
//! oldest window). With several instances, move the counters to Redis.

use std::collections::HashMap;
use std::hash::Hash;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use vantegrate_core_types::canonical_email;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RateLimitConfig {
    pub ip_max_attempts: u32,
    pub ip_window: Duration,
    pub email_max_failures: u32,
    pub email_window: Duration,
    /// `POST /auth/refresh`: at most this many calls per client IP per `refresh_ip_window`
    /// (every call counts; separate budget from login).
    pub refresh_ip_max_attempts: u32,
    pub refresh_ip_window: Duration,
    /// Upper bound of tracked keys per map (IPs, and email+tenant pairs).
    pub max_entries: usize,
}

impl Default for RateLimitConfig {
    /// S18: 10 attempts/min per IP, 5 failures/15 min per email+tenant; refresh: 30/min per IP.
    fn default() -> Self {
        Self {
            ip_max_attempts: 10,
            ip_window: Duration::from_secs(60),
            email_max_failures: 5,
            email_window: Duration::from_secs(15 * 60),
            refresh_ip_max_attempts: 30,
            refresh_ip_window: Duration::from_secs(60),
            max_entries: 10_000,
        }
    }
}

/// The attempt was refused; the caller may retry after this long (always at least one second).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limited {
    pub retry_after_secs: u64,
}

#[derive(Debug, Clone, Copy)]
struct Window {
    start: Instant,
    count: u32,
}

/// A bounded map of fixed windows.
struct Windows<K> {
    map: HashMap<K, Window>,
    max_entries: usize,
}

impl<K: Hash + Eq + Clone> Windows<K> {
    fn new(max_entries: usize) -> Self {
        Self {
            map: HashMap::new(),
            max_entries: max_entries.max(1),
        }
    }

    /// The live window of `key`, if any (an expired one counts as absent).
    fn live(&self, key: &K, window: Duration, now: Instant) -> Option<Window> {
        self.map
            .get(key)
            .copied()
            .filter(|w| now.saturating_duration_since(w.start) < window)
    }

    /// Adds one event to the key's window (starting a new one if needed); returns it.
    fn bump(&mut self, key: &K, window: Duration, now: Instant) -> Window {
        if let Some(w) = self.live(key, window, now) {
            let w = Window {
                count: w.count.saturating_add(1),
                ..w
            };
            self.map.insert(key.clone(), w);
            return w;
        }
        if !self.map.contains_key(key) && self.map.len() >= self.max_entries {
            self.map
                .retain(|_, w| now.saturating_duration_since(w.start) < window);
            if self.map.len() >= self.max_entries
                && let Some(oldest) = self
                    .map
                    .iter()
                    .min_by_key(|(_, w)| w.start)
                    .map(|(k, _)| k.clone())
            {
                self.map.remove(&oldest);
            }
        }
        let w = Window {
            start: now,
            count: 1,
        };
        self.map.insert(key.clone(), w);
        w
    }
}

fn retry_after(window: Window, length: Duration, now: Instant) -> Limited {
    let left = length.saturating_sub(now.saturating_duration_since(window.start));
    // Round up to whole seconds, never below one.
    let secs = left.as_secs() + u64::from(left.subsec_nanos() > 0);
    Limited {
        retry_after_secs: secs.max(1),
    }
}

struct State {
    ips: Windows<IpAddr>,
    refresh_ips: Windows<IpAddr>,
    accounts: Windows<(String, String)>,
}

pub struct LoginLimiter {
    config: RateLimitConfig,
    state: Mutex<State>,
}

impl LoginLimiter {
    pub fn new(config: RateLimitConfig) -> Self {
        let state = State {
            ips: Windows::new(config.max_entries),
            refresh_ips: Windows::new(config.max_entries),
            accounts: Windows::new(config.max_entries),
        };
        Self {
            config,
            state: Mutex::new(state),
        }
    }

    pub fn config(&self) -> &RateLimitConfig {
        &self.config
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // Counters stay consistent even if a holder panicked: keep serving.
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Counts one login attempt of `ip`; `Err` when the IP is over its budget.
    pub fn check_ip(&self, ip: IpAddr, now: Instant) -> Result<(), Limited> {
        let w = self.state().ips.bump(&ip, self.config.ip_window, now);
        if w.count > self.config.ip_max_attempts {
            return Err(retry_after(w, self.config.ip_window, now));
        }
        Ok(())
    }

    /// Counts one `POST /auth/refresh` call of `ip`; `Err` when the IP is over its refresh budget
    /// (independent of the login budget).
    pub fn check_refresh_ip(&self, ip: IpAddr, now: Instant) -> Result<(), Limited> {
        let window = self.config.refresh_ip_window;
        let w = self.state().refresh_ips.bump(&ip, window, now);
        if w.count > self.config.refresh_ip_max_attempts {
            return Err(retry_after(w, window, now));
        }
        Ok(())
    }

    /// Atomically reserves one failure slot of the email+tenant BEFORE the password is verified:
    /// the check and the increment happen under one lock, so parallel attempts cannot all pass
    /// the check before any failure is recorded. `Err` when the budget is already spent. A
    /// reserved slot is the failure itself: nothing else is recorded when verification fails, and
    /// [`Self::record_success`] clears it when the password was right.
    pub fn reserve_account(&self, tenant: &str, email: &str, now: Instant) -> Result<(), Limited> {
        let key = account_key(tenant, email);
        let window = self.config.email_window;
        let mut state = self.state();
        if let Some(w) = state.accounts.live(&key, window, now)
            && w.count >= self.config.email_max_failures
        {
            return Err(retry_after(w, window, now));
        }
        state.accounts.bump(&key, window, now);
        Ok(())
    }

    /// Gives back one slot taken by [`Self::reserve_account`] when the attempt ended in a server
    /// error: an infrastructure failure is not a failed login. Only the live window is touched
    /// (an expired one is already forgotten) and the count never goes below zero.
    pub fn refund_account(&self, tenant: &str, email: &str, now: Instant) {
        let key = account_key(tenant, email);
        let window = self.config.email_window;
        let mut state = self.state();
        let Some(w) = state.accounts.live(&key, window, now) else {
            return;
        };
        if w.count <= 1 {
            state.accounts.map.remove(&key);
        } else {
            state.accounts.map.insert(
                key,
                Window {
                    count: w.count - 1,
                    ..w
                },
            );
        }
    }

    /// A successful login clears the failure counter of the email+tenant (not the IP window).
    pub fn record_success(&self, tenant: &str, email: &str) {
        self.state()
            .accounts
            .map
            .remove(&account_key(tenant, email));
    }
}

/// Budgets of `POST /auth/password/forgot`: every request counts (the answer never depends on
/// whether the email exists), per client IP and per email+tenant.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgotLimitConfig {
    pub ip_max_requests: u32,
    pub ip_window: Duration,
    pub email_max_requests: u32,
    pub email_window: Duration,
    /// Upper bound of tracked keys per map.
    pub max_entries: usize,
}

impl Default for ForgotLimitConfig {
    /// 10 requests / 15 min per IP, 3 requests / hour per email+tenant.
    fn default() -> Self {
        Self {
            ip_max_requests: 10,
            ip_window: Duration::from_secs(15 * 60),
            email_max_requests: 3,
            email_window: Duration::from_secs(60 * 60),
            max_entries: 10_000,
        }
    }
}

struct ForgotState {
    ips: Windows<IpAddr>,
    accounts: Windows<(String, String)>,
}

/// Fixed-window limiter of password recovery requests (same bounded windows as [`LoginLimiter`];
/// process-local state).
pub struct ForgotLimiter {
    config: ForgotLimitConfig,
    state: Mutex<ForgotState>,
}

impl ForgotLimiter {
    pub fn new(config: ForgotLimitConfig) -> Self {
        let state = ForgotState {
            ips: Windows::new(config.max_entries),
            accounts: Windows::new(config.max_entries),
        };
        Self {
            config,
            state: Mutex::new(state),
        }
    }

    /// Counts one request of `ip` for `email` in `tenant`; `Err` when either budget is spent. The
    /// email is counted whether or not it belongs to a user, so refusing reveals nothing.
    pub fn check(
        &self,
        ip: IpAddr,
        tenant: &str,
        email: &str,
        now: Instant,
    ) -> Result<(), Limited> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let w = state.ips.bump(&ip, self.config.ip_window, now);
        if w.count > self.config.ip_max_requests {
            return Err(retry_after(w, self.config.ip_window, now));
        }
        let w = state
            .accounts
            .bump(&account_key(tenant, email), self.config.email_window, now);
        if w.count > self.config.email_max_requests {
            return Err(retry_after(w, self.config.email_window, now));
        }
        Ok(())
    }
}

/// One fixed-window counter per key, for a caller that names its own budget. Bounded like the
/// others and process-local.
pub struct KeyedLimiter<K> {
    max: u32,
    window: Duration,
    state: Mutex<Windows<K>>,
}

impl<K: Eq + Hash + Clone> KeyedLimiter<K> {
    pub fn new(max: u32, window: Duration, max_entries: usize) -> Self {
        Self {
            max,
            window,
            state: Mutex::new(Windows::new(max_entries)),
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, Windows<K>> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Counts one event of `key`; `Err` when the key is over its budget.
    pub fn check(&self, key: &K, now: Instant) -> Result<(), Limited> {
        let w = self.state().bump(key, self.window, now);
        if w.count > self.max {
            return Err(retry_after(w, self.window, now));
        }
        Ok(())
    }

    /// Whether the budget of `key` is used up (nothing is counted).
    pub fn is_spent(&self, key: &K, now: Instant) -> bool {
        self.state()
            .live(key, self.window, now)
            .is_some_and(|w| w.count >= self.max)
    }
}

/// Emails are case-insensitive per tenant (ADR-0001 D6), so `A@x` and `a@x` share one counter.
/// The key is the canonical email, the same value the store looks up (T21). The API only passes
/// emails that already canonicalize; anything else keys on its exact text, never a folded form.
fn account_key(tenant: &str, email: &str) -> (String, String) {
    let email = canonical_email(email).unwrap_or_else(|| email.to_string());
    (tenant.to_string(), email)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TENANT_A: &str = "tenant-a";
    const TENANT_B: &str = "tenant-b";
    const EMAIL: &str = "admin@example.test";

    fn ip(last: u8) -> IpAddr {
        IpAddr::from([192, 0, 2, last])
    }

    fn limiter() -> LoginLimiter {
        LoginLimiter::new(RateLimitConfig::default())
    }

    #[test]
    fn forgot_requests_are_limited_per_email_and_per_ip_independent_of_the_tenant_pair() {
        let l = ForgotLimiter::new(ForgotLimitConfig::default());
        let t0 = Instant::now();
        for i in 0..3 {
            assert!(l.check(ip(i), TENANT_A, EMAIL, t0).is_ok(), "{i}");
        }
        let limited = l.check(
            ip(9),
            TENANT_A,
            "ADMIN@example.test",
            t0 + Duration::from_secs(60),
        );
        assert_eq!(
            limited.unwrap_err().retry_after_secs,
            59 * 60,
            "same email, other IP, other case"
        );
        assert!(
            l.check(ip(9), TENANT_B, EMAIL, t0).is_ok(),
            "other tenant has its own budget"
        );
        for _ in 0..10 {
            l.check(ip(5), TENANT_A, "x@example.test", t0).ok();
        }
        // 10 requests per IP: the 11th from ip(5) is refused even for a fresh email.
        assert!(l.check(ip(5), TENANT_A, "fresh@example.test", t0).is_err());
        assert!(
            l.check(ip(5), TENANT_A, EMAIL, t0 + Duration::from_secs(60 * 60))
                .is_ok(),
            "windows are over"
        );
    }

    #[test]
    fn a_keyed_limiter_counts_per_key_and_stays_bounded() {
        let l = KeyedLimiter::new(2, Duration::from_secs(60), 3);
        let t0 = Instant::now();
        assert!(l.check(&1u32, t0).is_ok() && !l.is_spent(&1, t0));
        assert!(l.check(&1, t0).is_ok() && l.is_spent(&1, t0));
        let over = l.check(&1, t0 + Duration::from_secs(10)).unwrap_err();
        assert_eq!(over.retry_after_secs, 50);
        assert!(!l.is_spent(&2, t0));
        assert!(!l.is_spent(&1, t0 + Duration::from_secs(60)));
        assert!(l.check(&1, t0 + Duration::from_secs(60)).is_ok());
        for key in 10..50u32 {
            l.check(&key, t0 + Duration::from_secs(61)).unwrap();
            assert!(l.state().map.len() <= 3);
        }
    }

    #[test]
    fn defaults_are_the_s18_numbers() {
        let c = RateLimitConfig::default();
        assert_eq!(
            (c.ip_max_attempts, c.ip_window),
            (10, Duration::from_secs(60))
        );
        assert_eq!(
            (c.email_max_failures, c.email_window),
            (5, Duration::from_secs(15 * 60))
        );
    }

    #[test]
    fn the_eleventh_attempt_per_ip_in_a_minute_is_refused_with_retry_after() {
        let (l, t0) = (limiter(), Instant::now());
        for i in 0..10 {
            assert!(
                l.check_ip(ip(1), t0 + Duration::from_secs(i)).is_ok(),
                "{i}"
            );
        }
        let err = l.check_ip(ip(1), t0 + Duration::from_secs(20)).unwrap_err();
        assert_eq!(err.retry_after_secs, 40, "window started at t0, now t0+20s");
        assert!(
            l.check_ip(ip(2), t0 + Duration::from_secs(20)).is_ok(),
            "other IP unaffected"
        );
        assert!(
            l.check_ip(ip(1), t0 + Duration::from_secs(60)).is_ok(),
            "a fresh window starts after 60 s"
        );
    }

    #[test]
    fn retry_after_is_at_least_one_second_and_rounds_up() {
        let (l, t0) = (limiter(), Instant::now());
        for _ in 0..10 {
            l.check_ip(ip(1), t0).unwrap();
        }
        let almost = t0 + Duration::from_millis(59_900);
        assert_eq!(l.check_ip(ip(1), almost).unwrap_err().retry_after_secs, 1);
        let half = t0 + Duration::from_millis(30_500);
        assert_eq!(l.check_ip(ip(1), half).unwrap_err().retry_after_secs, 30);
    }

    #[test]
    fn a_successful_login_does_not_reset_the_ip_window() {
        let (l, t0) = (limiter(), Instant::now());
        for _ in 0..10 {
            l.check_ip(ip(1), t0).unwrap();
            l.record_success(TENANT_A, EMAIL);
        }
        assert!(l.check_ip(ip(1), t0).is_err());
    }

    #[test]
    fn the_fifth_reserved_failure_locks_the_account_until_the_window_ends() {
        let (l, t0) = (limiter(), Instant::now());
        for i in 0..5 {
            assert!(l.reserve_account(TENANT_A, EMAIL, t0).is_ok(), "{i}");
        }
        let locked = l
            .reserve_account(TENANT_A, EMAIL, t0 + Duration::from_secs(60))
            .unwrap_err();
        assert_eq!(locked.retry_after_secs, 14 * 60);
        assert!(
            l.reserve_account(TENANT_A, EMAIL, t0 + Duration::from_secs(15 * 60))
                .is_ok(),
            "the window is over"
        );
    }

    #[test]
    fn parallel_reservations_never_exceed_the_budget() {
        let l = std::sync::Arc::new(limiter());
        let t0 = Instant::now();
        let handles: Vec<_> = (0..64)
            .map(|_| {
                let l = l.clone();
                std::thread::spawn(move || l.reserve_account(TENANT_A, EMAIL, t0).is_ok())
            })
            .collect();
        let granted = handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|ok| *ok)
            .count();
        assert_eq!(granted, 5);
    }

    #[test]
    fn the_account_key_is_the_canonical_email_the_store_looks_up() {
        for raw in ["Admin@Example.test", " admin@EXAMPLE.test ", "a+B@x.test"] {
            assert_eq!(
                account_key(TENANT_A, raw).1,
                canonical_email(raw).unwrap(),
                "{raw:?}"
            );
        }
        // Non-ASCII is never case-folded into an ASCII bucket (U+0130, KELVIN SIGN).
        for raw in ["adm\u{0130}n@example.test", "\u{212A}@example.test"] {
            assert_eq!(canonical_email(raw), None);
            assert_ne!(account_key(TENANT_A, raw).1, account_key(TENANT_A, EMAIL).1);
            assert_ne!(account_key(TENANT_A, raw).1, "admin@example.test");
            assert_ne!(account_key(TENANT_A, raw).1, "k@example.test");
        }
    }

    #[test]
    fn reservations_are_per_tenant_and_case_insensitive_email() {
        let (l, t0) = (limiter(), Instant::now());
        l.reserve_account(TENANT_A, "Admin@Example.test", t0)
            .unwrap();
        for _ in 0..4 {
            l.reserve_account(TENANT_A, " admin@EXAMPLE.test ", t0)
                .unwrap();
        }
        assert!(l.reserve_account(TENANT_A, EMAIL, t0).is_err());
        assert!(
            l.reserve_account(TENANT_B, EMAIL, t0).is_ok(),
            "same email, other tenant"
        );
        assert!(
            l.reserve_account(TENANT_A, "other@example.test", t0)
                .is_ok()
        );
    }

    #[test]
    fn a_successful_login_clears_the_account_reservations_only() {
        let (l, t0) = (limiter(), Instant::now());
        for _ in 0..4 {
            l.reserve_account(TENANT_A, EMAIL, t0).unwrap();
            l.reserve_account(TENANT_B, EMAIL, t0).unwrap();
        }
        l.record_success(TENANT_A, EMAIL);
        l.reserve_account(TENANT_A, EMAIL, t0).unwrap();
        l.reserve_account(TENANT_B, EMAIL, t0).unwrap();
        assert!(
            l.reserve_account(TENANT_A, EMAIL, t0).is_ok(),
            "counter restarted at 1"
        );
        assert!(
            l.reserve_account(TENANT_B, EMAIL, t0).is_err(),
            "other tenant untouched"
        );
    }

    #[test]
    fn memory_is_bounded_and_prefers_dropping_expired_then_oldest_entries() {
        let l = LoginLimiter::new(RateLimitConfig {
            max_entries: 3,
            ..RateLimitConfig::default()
        });
        let t0 = Instant::now();
        for i in 0..50u8 {
            l.check_ip(ip(i), t0 + Duration::from_millis(u64::from(i)))
                .unwrap();
            l.reserve_account(TENANT_A, &format!("u{i}@example.test"), t0)
                .unwrap();
            let s = l.state();
            assert!(s.ips.map.len() <= 3 && s.accounts.map.len() <= 3);
        }
        // The newest entries survive; the oldest were evicted.
        let s = l.state();
        assert!(s.ips.map.contains_key(&ip(49)) && !s.ips.map.contains_key(&ip(0)));
    }

    #[test]
    fn a_refunded_slot_can_be_reserved_again_and_only_one_is_released() {
        let (l, t0) = (limiter(), Instant::now());
        for _ in 0..5 {
            l.reserve_account(TENANT_A, EMAIL, t0).unwrap();
        }
        assert!(l.reserve_account(TENANT_A, EMAIL, t0).is_err(), "spent");
        l.refund_account(TENANT_A, " Admin@Example.test ", t0);
        assert!(
            l.reserve_account(TENANT_A, EMAIL, t0).is_ok(),
            "one slot came back"
        );
        assert!(
            l.reserve_account(TENANT_A, EMAIL, t0).is_err(),
            "only one slot came back"
        );
    }

    #[test]
    fn refunding_the_only_slot_forgets_the_key_and_unknown_keys_are_a_no_op() {
        let (l, t0) = (limiter(), Instant::now());
        l.refund_account(TENANT_A, EMAIL, t0); // nothing reserved: no-op, no panic
        l.reserve_account(TENANT_A, EMAIL, t0).unwrap();
        l.reserve_account(TENANT_B, EMAIL, t0).unwrap();
        l.refund_account(TENANT_A, EMAIL, t0);
        let s = l.state();
        assert!(!s.accounts.map.contains_key(&account_key(TENANT_A, EMAIL)));
        assert_eq!(
            s.accounts.map[&account_key(TENANT_B, EMAIL)].count,
            1,
            "other tenant untouched"
        );
    }

    #[test]
    fn refunds_apply_to_the_live_window_only_and_never_underflow() {
        let (l, t0) = (limiter(), Instant::now());
        l.reserve_account(TENANT_A, EMAIL, t0).unwrap();
        let later = t0 + Duration::from_secs(15 * 60);
        l.reserve_account(TENANT_A, EMAIL, later).unwrap(); // a new window, count 1
        l.reserve_account(TENANT_A, EMAIL, later).unwrap(); // count 2
        // Refunds only ever release slots of the live window; extra refunds never underflow.
        l.refund_account(TENANT_A, EMAIL, later);
        l.refund_account(TENANT_A, EMAIL, later);
        l.refund_account(TENANT_A, EMAIL, later);
        assert!(l.state().accounts.map.is_empty());
    }

    #[test]
    fn refresh_defaults_are_30_per_minute_per_ip() {
        let c = RateLimitConfig::default();
        assert_eq!(
            (c.refresh_ip_max_attempts, c.refresh_ip_window),
            (30, Duration::from_secs(60))
        );
    }

    #[test]
    fn the_31st_refresh_per_ip_in_a_minute_is_refused_with_retry_after() {
        let (l, t0) = (limiter(), Instant::now());
        for i in 0..30 {
            assert!(l.check_refresh_ip(ip(1), t0).is_ok(), "{i}");
        }
        let err = l
            .check_refresh_ip(ip(1), t0 + Duration::from_secs(20))
            .unwrap_err();
        assert_eq!(err.retry_after_secs, 40);
        assert!(l.check_refresh_ip(ip(2), t0).is_ok(), "other IP unaffected");
        assert!(
            l.check_refresh_ip(ip(1), t0 + Duration::from_secs(60))
                .is_ok(),
            "a fresh window"
        );
    }

    #[test]
    fn refresh_and_login_budgets_are_independent() {
        let (l, t0) = (limiter(), Instant::now());
        for _ in 0..10 {
            l.check_ip(ip(1), t0).unwrap();
        }
        assert!(l.check_ip(ip(1), t0).is_err());
        assert!(
            l.check_refresh_ip(ip(1), t0).is_ok(),
            "login exhaustion does not block refresh"
        );
        for _ in 0..30 {
            let _ = l.check_refresh_ip(ip(3), t0);
        }
        assert!(
            l.check_ip(ip(3), t0).is_ok(),
            "refresh does not spend login"
        );
    }
}
