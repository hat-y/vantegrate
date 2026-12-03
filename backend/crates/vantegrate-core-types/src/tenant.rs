use uuid::Uuid;

/// The tenant a request runs for. Created only by tenant resolution and carried in request
/// extensions; every tenant-scoped query is opened from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TenantContext {
    pub id: Uuid,
    pub slug: String,
}
