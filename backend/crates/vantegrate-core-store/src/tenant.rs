//! [`TenantContext`] (the proof that a request belongs to one resolved, active tenant) and the
//! short-TTL lookup cache in front of the `tenants` table.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use uuid::Uuid;

/// The tenant a request runs for. [`crate::Store::begin_tenant`] accepts nothing else.
///
/// It can only come out of [`crate::Store::find_active_tenant`] (tenant resolution): the fields
/// are private and the constructor is crate-private, so no other crate (handlers, middleware,
/// tests) can fabricate a tenant context from an arbitrary id.
///
/// ```compile_fail,E0451
/// let _ = vantegrate_core_store::TenantContext { id: uuid::Uuid::nil(), slug: "x".into() };
/// ```
///
/// ```compile_fail,E0624
/// let _ = vantegrate_core_store::TenantContext::new(uuid::Uuid::nil(), "x".into());
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TenantContext {
    id: Uuid,
    slug: String,
    /// The administrator acting as someone else in a "Ver como" session (login-as L4). Set only
    /// by the request's principal once the session is validated; [`crate::Store::begin_tenant`]
    /// turns it into the transaction setting `app.impersonator_id`, which the `impersonator_id`
    /// column defaults of the audit tables read, so every write of the request records it.
    impersonator: Option<Uuid>,
}

impl TenantContext {
    pub(crate) fn new(id: Uuid, slug: String) -> Self {
        Self {
            id,
            slug,
            impersonator: None,
        }
    }

    /// The same tenant for a request made by `admin` while acting as another person: every
    /// transaction begun with it records `admin` as the impersonator of what it writes.
    #[must_use]
    pub fn with_impersonator(mut self, admin: Uuid) -> Self {
        self.impersonator = Some(admin);
        self
    }

    pub fn impersonator(&self) -> Option<Uuid> {
        self.impersonator
    }

    pub fn id(&self) -> Uuid {
        self.id
    }

    pub fn slug(&self) -> &str {
        &self.slug
    }
}

/// Bounded in-memory cache of tenant lookups by slug, with a TTL and negative caching of unknown
/// (or inactive) slugs. Correctness bound: a tenant deactivated in the database stops resolving
/// at most `ttl` later. Positive and negative entries live in separate maps so that a flood of
/// random unknown slugs cannot evict real tenants. A `ttl` of zero disables the cache.
///
/// Time is passed in (`now`) so expiry is unit-testable without sleeping.
pub(crate) struct TenantCache {
    ttl: Duration,
    max_entries: usize,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    found: HashMap<String, (Instant, TenantContext)>,
    missing: HashMap<String, Instant>,
}

/// Result of a cache lookup: `None` = not cached (ask the database).
pub(crate) type Cached = Option<Option<TenantContext>>;

impl TenantCache {
    pub(crate) fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            ttl,
            max_entries: max_entries.max(1),
            inner: Mutex::new(Inner::default()),
        }
    }

    fn fresh(&self, inserted: Instant, now: Instant) -> bool {
        now.saturating_duration_since(inserted) < self.ttl
    }

    pub(crate) fn get(&self, slug: &str, now: Instant) -> Cached {
        if self.ttl.is_zero() {
            return None;
        }
        let inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, tenant)) = inner.found.get(slug) {
            return self.fresh(*at, now).then(|| Some(tenant.clone()));
        }
        match inner.missing.get(slug) {
            Some(at) => self.fresh(*at, now).then_some(None),
            None => None,
        }
    }

    pub(crate) fn put(&self, slug: &str, tenant: Option<&TenantContext>, now: Instant) {
        if self.ttl.is_zero() {
            return;
        }
        let ttl = self.ttl;
        let max = self.max_entries;
        let mut inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let Inner { found, missing } = &mut *inner;
        // A slug lives in exactly one map.
        match tenant {
            Some(t) => {
                missing.remove(slug);
                make_room(found, slug, max, ttl, now, |(at, _)| *at);
                found.insert(slug.to_string(), (now, t.clone()));
            }
            None => {
                found.remove(slug);
                make_room(missing, slug, max, ttl, now, |at| *at);
                missing.insert(slug.to_string(), now);
            }
        }
    }
}

/// Ensures one more entry for `key` fits: drops expired entries, then the oldest if still full.
fn make_room<V>(
    map: &mut HashMap<String, V>,
    key: &str,
    max: usize,
    ttl: Duration,
    now: Instant,
    inserted_at: impl Fn(&V) -> Instant,
) {
    if map.contains_key(key) || map.len() < max {
        return;
    }
    map.retain(|_, v| now.saturating_duration_since(inserted_at(v)) < ttl);
    while map.len() >= max {
        let Some(oldest) = map
            .iter()
            .min_by_key(|(_, v)| inserted_at(v))
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        map.remove(&oldest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TTL: Duration = Duration::from_secs(5);

    fn tenant(slug: &str) -> TenantContext {
        TenantContext::new(Uuid::now_v7(), slug.to_string())
    }

    #[test]
    fn serves_a_cached_tenant_until_the_ttl_elapses() {
        let c = TenantCache::new(TTL, 8);
        let t0 = Instant::now();
        let acme = tenant("acme");
        assert_eq!(c.get("acme", t0), None, "cold cache");
        c.put("acme", Some(&acme), t0);
        assert_eq!(
            c.get("acme", t0 + TTL - Duration::from_millis(1)),
            Some(Some(acme))
        );
        assert_eq!(c.get("acme", t0 + TTL), None, "expired exactly at the ttl");
    }

    #[test]
    fn caches_unknown_slugs_negatively_for_the_same_ttl() {
        let c = TenantCache::new(TTL, 8);
        let t0 = Instant::now();
        c.put("ghost", None, t0);
        assert_eq!(c.get("ghost", t0 + Duration::from_secs(1)), Some(None));
        assert_eq!(c.get("ghost", t0 + TTL), None);
    }

    #[test]
    fn a_later_answer_replaces_the_earlier_one_for_the_same_slug() {
        let c = TenantCache::new(TTL, 8);
        let t0 = Instant::now();
        c.put("x", None, t0);
        let x = tenant("x");
        c.put("x", Some(&x), t0 + Duration::from_secs(1));
        assert_eq!(c.get("x", t0 + Duration::from_secs(2)), Some(Some(x)));
        c.put("x", None, t0 + Duration::from_secs(3));
        assert_eq!(c.get("x", t0 + Duration::from_secs(4)), Some(None));
    }

    #[test]
    fn is_bounded_and_keeps_the_newest_entries() {
        let c = TenantCache::new(TTL, 3);
        let t0 = Instant::now();
        for i in 0..10u64 {
            c.put(&format!("ghost{i}"), None, t0 + Duration::from_millis(i));
        }
        let now = t0 + Duration::from_millis(10);
        assert_eq!(c.inner.lock().unwrap().missing.len(), 3);
        assert_eq!(c.get("ghost0", now), None, "oldest evicted");
        assert_eq!(c.get("ghost9", now), Some(None), "newest kept");
    }

    #[test]
    fn a_flood_of_unknown_slugs_does_not_evict_real_tenants() {
        let c = TenantCache::new(TTL, 2);
        let t0 = Instant::now();
        let acme = tenant("acme");
        c.put("acme", Some(&acme), t0);
        for i in 0..100u64 {
            c.put(&format!("junk{i}"), None, t0 + Duration::from_millis(i));
        }
        assert_eq!(
            c.get("acme", t0 + Duration::from_millis(100)),
            Some(Some(acme))
        );
    }

    #[test]
    fn zero_ttl_disables_the_cache() {
        let c = TenantCache::new(Duration::ZERO, 8);
        let t0 = Instant::now();
        c.put("acme", Some(&tenant("acme")), t0);
        c.put("ghost", None, t0);
        assert_eq!(c.get("acme", t0), None);
        assert_eq!(c.get("ghost", t0), None);
    }
}
