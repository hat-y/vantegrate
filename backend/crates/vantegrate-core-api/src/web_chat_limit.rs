//! Abuse limits of the public web chat (T64, S35, ADR-0001 D59): in-memory fixed windows, one
//! budget per client address and one per (tenant, session), separate for sending and reading.
//! Same model as the login limiter (D15): process-local, bounded, the window starts at the first
//! event of a key, every attempt counts (a refused or invalid request spends budget too, so
//! garbage cannot be retried for free). With more than one instance the budgets multiply by the
//! instance count; move them to Redis together with the login counters.
//!
//! Defaults (per [`WebChatLimits::default`]): send 30 per IP and 10 per session per 60 s window;
//! read 120 per IP and 30 per session per 60 s window (the widget polls every 5 s = 12 per
//! minute per open tab; the IP budget leaves room for an office behind one NAT).
//!
//! A web channel (S32) also bounds, per hour: the conversations one address opens (10; an address
//! over it does not spend the channel's), the new conversations the assistant takes (300: past
//! them they wait for a person), the new conversations at all (2000), the messages one
//! conversation sends to the assistant (60: past them it waits for a person) and, per address and
//! window like reading, the public read of the channel.

use std::collections::HashMap;
use std::hash::Hash;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebChatLimits {
    pub window: Duration,
    pub send_ip_max: u32,
    pub send_session_max: u32,
    pub read_ip_max: u32,
    pub read_session_max: u32,
    /// Upper bound of tracked keys per map.
    pub max_entries: usize,
}

impl Default for WebChatLimits {
    fn default() -> Self {
        Self {
            window: Duration::from_secs(60),
            send_ip_max: 30,
            send_session_max: 10,
            read_ip_max: 120,
            read_session_max: 30,
            max_entries: 10_000,
        }
    }
}

/// The window of the budgets of new conversations.
pub const NEW_WINDOW: Duration = Duration::from_secs(3600);
/// New conversations of one channel from one address per [`NEW_WINDOW`].
pub const NEW_PER_ADDRESS: u32 = 10;
/// New conversations of one channel per [`NEW_WINDOW`] that the assistant takes.
pub const NEW_ASSISTED_PER_CHANNEL: u32 = 300;
/// New conversations of one channel per [`NEW_WINDOW`], at all.
pub const NEW_PER_CHANNEL: u32 = 2000;
/// Messages of one conversation per [`NEW_WINDOW`] that go to the assistant.
pub const ASSISTED_MESSAGES: u32 = 60;

/// Who takes a new conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    Assistant,
    People,
}

/// Refused; the caller may retry after this many seconds (at least one).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limited {
    pub retry_after_secs: u64,
}

struct Windows<K> {
    map: HashMap<K, (Instant, u32)>,
    max_entries: usize,
}

impl<K: Hash + Eq + Clone> Windows<K> {
    fn new(max_entries: usize) -> Self {
        Self {
            map: HashMap::new(),
            max_entries: max_entries.max(1),
        }
    }

    /// Counts one event of `key` and returns how many the live window holds; `Err` when that is
    /// over `max`.
    fn hit(&mut self, key: &K, max: u32, window: Duration, now: Instant) -> Result<u32, Limited> {
        let live = |start: Instant| now.saturating_duration_since(start) < window;
        let (start, count) = match self.map.get(key).copied() {
            Some((start, count)) if live(start) => (start, count.saturating_add(1)),
            _ => {
                if !self.map.contains_key(key) && self.map.len() >= self.max_entries {
                    self.map.retain(|_, (s, _)| live(*s));
                    if self.map.len() >= self.max_entries
                        && let Some(oldest) = self
                            .map
                            .iter()
                            .min_by_key(|(_, (s, _))| *s)
                            .map(|(k, _)| k.clone())
                    {
                        self.map.remove(&oldest);
                    }
                }
                (now, 1)
            }
        };
        self.map.insert(key.clone(), (start, count));
        if count > max {
            let left = window.saturating_sub(now.saturating_duration_since(start));
            let secs = left.as_secs() + u64::from(left.subsec_nanos() > 0);
            return Err(Limited {
                retry_after_secs: secs.max(1),
            });
        }
        Ok(count)
    }
}

struct State {
    send_ips: Windows<IpAddr>,
    send_sessions: Windows<(String, String)>,
    read_ips: Windows<IpAddr>,
    read_sessions: Windows<(String, String)>,
    new_from: Windows<(Uuid, IpAddr)>,
    new_on: Windows<Uuid>,
    assisted: Windows<Uuid>,
    page_ips: Windows<IpAddr>,
}

pub struct WebChatLimiter {
    limits: WebChatLimits,
    state: Mutex<State>,
}

impl WebChatLimiter {
    pub fn new(limits: WebChatLimits) -> Self {
        let n = limits.max_entries;
        Self {
            state: Mutex::new(State {
                send_ips: Windows::new(n),
                send_sessions: Windows::new(n),
                read_ips: Windows::new(n),
                read_sessions: Windows::new(n),
                new_from: Windows::new(n),
                new_on: Windows::new(n),
                assisted: Windows::new(n),
                page_ips: Windows::new(n),
            }),
            limits,
        }
    }

    pub fn limits(&self) -> &WebChatLimits {
        &self.limits
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn check_send_ip(&self, ip: IpAddr, now: Instant) -> Result<(), Limited> {
        let l = &self.limits;
        self.state()
            .send_ips
            .hit(&ip, l.send_ip_max, l.window, now)?;
        Ok(())
    }

    pub fn check_send_session(
        &self,
        tenant: &str,
        session: &str,
        now: Instant,
    ) -> Result<(), Limited> {
        let l = &self.limits;
        let key = (tenant.to_string(), session.to_string());
        self.state()
            .send_sessions
            .hit(&key, l.send_session_max, l.window, now)?;
        Ok(())
    }

    /// One more conversation opened on the channel `line` from `ip`.
    pub fn check_new_conversation(
        &self,
        line: Uuid,
        ip: IpAddr,
        now: Instant,
    ) -> Result<Admission, Limited> {
        let mut state = self.state();
        state
            .new_from
            .hit(&(line, ip), NEW_PER_ADDRESS, NEW_WINDOW, now)?;
        let count = state.new_on.hit(&line, NEW_PER_CHANNEL, NEW_WINDOW, now)?;
        Ok(if count > NEW_ASSISTED_PER_CHANNEL {
            Admission::People
        } else {
            Admission::Assistant
        })
    }

    /// One more message of `conversation` for the assistant; `false` when it has to wait for a
    /// person. The budget then starts over: a person may hand the conversation back.
    pub fn check_assisted_message(&self, conversation: Uuid, now: Instant) -> bool {
        let mut state = self.state();
        let within = state
            .assisted
            .hit(&conversation, ASSISTED_MESSAGES, NEW_WINDOW, now)
            .is_ok();
        if !within {
            state.assisted.map.remove(&conversation);
        }
        within
    }

    /// The public read of a channel, with the budget of reading messages but its own count.
    pub fn check_page_ip(&self, ip: IpAddr, now: Instant) -> Result<(), Limited> {
        let l = &self.limits;
        self.state()
            .page_ips
            .hit(&ip, l.read_ip_max, l.window, now)?;
        Ok(())
    }

    pub fn check_read_ip(&self, ip: IpAddr, now: Instant) -> Result<(), Limited> {
        let l = &self.limits;
        self.state()
            .read_ips
            .hit(&ip, l.read_ip_max, l.window, now)?;
        Ok(())
    }

    pub fn check_read_session(
        &self,
        tenant: &str,
        session: &str,
        now: Instant,
    ) -> Result<(), Limited> {
        let l = &self.limits;
        let key = (tenant.to_string(), session.to_string());
        self.state()
            .read_sessions
            .hit(&key, l.read_session_max, l.window, now)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limiter(max: u32, entries: usize) -> WebChatLimiter {
        WebChatLimiter::new(WebChatLimits {
            window: Duration::from_secs(60),
            send_ip_max: max,
            send_session_max: max,
            read_ip_max: max,
            read_session_max: max,
            max_entries: entries,
        })
    }

    #[test]
    fn the_budget_is_spent_then_refused_with_the_time_left_and_reopens() {
        let l = limiter(2, 10);
        let t0 = Instant::now();
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        assert!(l.check_send_ip(ip, t0).is_ok());
        assert!(l.check_send_ip(ip, t0 + Duration::from_secs(1)).is_ok());
        let e = l
            .check_send_ip(ip, t0 + Duration::from_secs(20))
            .unwrap_err();
        assert_eq!(e.retry_after_secs, 40);
        // the refusal itself keeps counting, the window does not slide
        let e = l
            .check_send_ip(ip, t0 + Duration::from_secs(59))
            .unwrap_err();
        assert_eq!(e.retry_after_secs, 1);
        assert!(l.check_send_ip(ip, t0 + Duration::from_secs(60)).is_ok());
    }

    #[test]
    fn keys_sessions_tenants_and_kinds_do_not_share_budgets() {
        let l = limiter(1, 10);
        let t = Instant::now();
        assert!(l.check_send_session("acme", "s1", t).is_ok());
        assert!(l.check_send_session("acme", "s1", t).is_err());
        assert!(l.check_send_session("acme", "s2", t).is_ok());
        assert!(
            l.check_send_session("globex", "s1", t).is_ok(),
            "same session id, other tenant"
        );
        assert!(
            l.check_read_session("acme", "s1", t).is_ok(),
            "reading has its own budget"
        );
        let ip: IpAddr = "10.0.0.2".parse().unwrap();
        assert!(l.check_send_ip(ip, t).is_ok());
        assert!(l.check_read_ip(ip, t).is_ok());
    }

    #[test]
    fn a_refused_address_does_not_spend_the_channel_and_both_windows_reopen() {
        let l = limiter(1, 10_000);
        let t = Instant::now();
        let line = Uuid::from_u128(1);
        let ip = |n: u32| IpAddr::from(std::net::Ipv4Addr::from(n));
        for _ in 0..NEW_PER_ADDRESS {
            assert_eq!(
                l.check_new_conversation(line, ip(1), t),
                Ok(Admission::Assistant)
            );
        }
        for _ in 0..NEW_PER_CHANNEL {
            let e = l.check_new_conversation(line, ip(1), t).unwrap_err();
            assert_eq!(e.retry_after_secs, 3600);
        }
        for n in NEW_PER_ADDRESS..NEW_PER_CHANNEL {
            let taken = if n < NEW_ASSISTED_PER_CHANNEL {
                Admission::Assistant
            } else {
                Admission::People
            };
            assert_eq!(
                l.check_new_conversation(line, ip(n + 1), t),
                Ok(taken),
                "{n}"
            );
        }
        assert!(l.check_new_conversation(line, ip(9_999), t).is_err());
        assert!(
            l.check_new_conversation(Uuid::from_u128(2), ip(1), t)
                .is_ok()
        );
        assert_eq!(
            l.check_new_conversation(line, ip(1), t + NEW_WINDOW),
            Ok(Admission::Assistant)
        );
    }

    #[test]
    fn a_conversation_has_its_messages_for_the_assistant_and_starts_over_after_waiting() {
        let l = limiter(1, 10);
        let t = Instant::now();
        let conversation = Uuid::from_u128(1);
        for _ in 0..ASSISTED_MESSAGES {
            assert!(l.check_assisted_message(conversation, t));
        }
        assert!(!l.check_assisted_message(conversation, t));
        assert!(l.check_assisted_message(conversation, t));
        assert!(l.check_assisted_message(Uuid::from_u128(2), t));
    }

    #[test]
    fn the_map_stays_bounded_dropping_the_oldest_window() {
        let l = limiter(1, 2);
        let t = Instant::now();
        assert!(l.check_send_session("a", "1", t).is_ok());
        assert!(
            l.check_send_session("a", "2", t + Duration::from_secs(1))
                .is_ok()
        );
        assert!(
            l.check_send_session("a", "3", t + Duration::from_secs(2))
                .is_ok()
        );
        assert_eq!(l.state().send_sessions.map.len(), 2);
        // "1" was evicted: it starts fresh (documented trade-off of a bounded map)
        assert!(
            l.check_send_session("a", "1", t + Duration::from_secs(3))
                .is_ok()
        );
    }

    #[test]
    fn defaults_are_the_documented_numbers() {
        let d = WebChatLimits::default();
        assert_eq!(
            (
                d.send_ip_max,
                d.send_session_max,
                d.read_ip_max,
                d.read_session_max,
                d.window.as_secs()
            ),
            (30, 10, 120, 30, 60)
        );
    }
}
