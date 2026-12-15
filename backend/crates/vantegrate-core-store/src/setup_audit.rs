//! Setup Audit Trail (T34, migration 0018, ADR-0001 D40): one append-only row per accepted setup
//! change, inserted by the caller's store function inside the change's own transaction (a change
//! that rolls back leaves no row). The app role can only SELECT and INSERT.

use serde_json::Value;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// One audit row. `section` groups the setup area (`navigation`); `target_type`/`target_key` name
/// what changed; `before`/`after` are JSON snapshots (`None` when there is none).
pub struct SetupAuditEntry<'a> {
    pub actor: Uuid,
    pub action: &'a str,
    pub section: &'a str,
    pub target_type: &'a str,
    pub target_key: &'a str,
    pub before: Option<&'a Value>,
    pub after: Option<&'a Value>,
}

impl TenantTx {
    /// Appends one row to `setup_audit_trail` for this tenant.
    pub async fn insert_setup_audit(&mut self, e: &SetupAuditEntry<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO setup_audit_trail \
               (id, tenant_id, actor_id, action, section, target_type, target_key, before, after) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9::text::jsonb)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(e.actor)
        .bind(e.action)
        .bind(e.section)
        .bind(e.target_type)
        .bind(e.target_key)
        .bind(e.before.map(Value::to_string))
        .bind(e.after.map(Value::to_string))
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}

impl TenantTx {
    /// An audit row written by the system itself (`provision`): no actor (`actor_id` NULL).
    pub async fn insert_system_setup_audit(
        &mut self,
        action: &str,
        section: &str,
        target_type: &str,
        target_key: &str,
        before: Option<&Value>,
        after: Option<&Value>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO setup_audit_trail \
               (id, tenant_id, actor_id, action, section, target_type, target_key, before, after) \
             VALUES ($1, $2, NULL, $3, $4, $5, $6, $7::text::jsonb, $8::text::jsonb)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(action)
        .bind(section)
        .bind(target_type)
        .bind(target_key)
        .bind(before.map(Value::to_string))
        .bind(after.map(Value::to_string))
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
