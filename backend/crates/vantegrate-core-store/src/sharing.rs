//! Manual record shares and sharing rules (T9d, ADR-0001 D30): the SQL behind the sharing routes.
//! Who sees what is decided in ONE place, [`crate::records::Visibility::sql`], which reads these
//! two tables; this module only stores them. Runs only on a [`TenantTx`] (RLS scopes every
//! statement); migration 0013 gives the app role no UPDATE on shares and column-level UPDATE on
//! rules.

use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_types::sharing::{ShareDto, ShareUser, SharingRuleDto};

use crate::custom_objects::iso;
use crate::{StoreError, TenantTx, new_id};

/// A manual share with the user it is granted to.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ShareRow {
    pub id: Uuid,
    pub record_id: Uuid,
    pub user_id: Uuid,
    pub access_level: String,
    pub shared_by: Option<Uuid>,
    pub shared_at: DateTime<Utc>,
    pub email: String,
    pub display_name: String,
}

impl ShareRow {
    pub fn dto(&self) -> ShareDto {
        ShareDto {
            id: self.id.to_string(),
            record_id: self.record_id.to_string(),
            user_id: self.user_id.to_string(),
            access_level: self.access_level.clone(),
            shared_by: self.shared_by.map(|u| u.to_string()),
            shared_at: iso(self.shared_at),
            user: ShareUser {
                username: self.email.clone(),
                display_name: self.display_name.clone(),
            },
        }
    }
}

const SHARE_COLS: &str = "s.id, s.record_id, s.user_id, s.access_level, s.shared_by, s.shared_at, \
     u.email, u.display_name";

/// A sharing rule; the target is the user id or the role key, whichever `target_type` says.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RuleRow {
    pub id: Uuid,
    pub name: String,
    criteria: String,
    pub target_type: String,
    pub target_user_id: Option<Uuid>,
    pub target_role_id: Option<Uuid>,
    pub target_role_key: Option<String>,
    pub access_level: String,
    pub active: bool,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl RuleRow {
    /// The target as the wire's `sharedWithId`: user id or role key.
    pub fn shared_with(&self) -> String {
        match (self.target_user_id, &self.target_role_key) {
            (Some(user), _) => user.to_string(),
            (None, Some(key)) => key.clone(),
            (None, None) => String::new(),
        }
    }

    pub fn criteria(&self) -> Value {
        serde_json::from_str(&self.criteria).unwrap_or(Value::Array(Vec::new()))
    }

    pub fn dto(&self, object_api_name: &str) -> SharingRuleDto {
        SharingRuleDto {
            id: self.id.to_string(),
            object_api_name: object_api_name.to_string(),
            name: self.name.clone(),
            criteria: self.criteria(),
            shared_with_type: self.target_type.clone(),
            shared_with_id: self.shared_with(),
            access_level: self.access_level.clone(),
            active: self.active,
            created_by: self.created_by.map(|u| u.to_string()),
            created_at: iso(self.created_at),
            updated_at: iso(self.updated_at),
        }
    }
}

const RULE_COLS: &str = "sr.id, sr.name, sr.criteria::text AS criteria, sr.target_type, \
     sr.target_user_id, sr.target_role_id, ro.key AS target_role_key, sr.access_level, sr.active, sr.created_by, \
     sr.created_at, sr.updated_at";
const RULE_FROM: &str = "sharing_rules sr LEFT JOIN roles ro \
     ON ro.id = sr.target_role_id AND ro.tenant_id = sr.tenant_id";

/// What a rule stores; `target` is a user id or a role id by `target_type`.
pub struct NewRule<'a> {
    pub object_id: Uuid,
    pub name: &'a str,
    pub criteria: &'a Value,
    pub target_type: &'a str,
    pub target_user_id: Option<Uuid>,
    pub target_role_id: Option<Uuid>,
    pub access_level: &'a str,
    pub created_by: Uuid,
}

impl TenantTx {
    /// Shares `record` with `user`; `None` when the pair is already shared (any level).
    pub async fn insert_share(
        &mut self,
        record_id: Uuid,
        user_id: Uuid,
        access_level: &str,
        shared_by: Uuid,
    ) -> Result<Option<ShareRow>, StoreError> {
        let inserted: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO record_shares (id, tenant_id, record_id, user_id, access_level, shared_by) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT ON CONSTRAINT record_shares_unique DO NOTHING RETURNING id",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(record_id)
        .bind(user_id)
        .bind(access_level)
        .bind(shared_by)
        .fetch_optional(&mut **self)
        .await?;
        match inserted {
            Some(id) => self.find_share(id).await,
            None => Ok(None),
        }
    }

    async fn find_share(&mut self, id: Uuid) -> Result<Option<ShareRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {SHARE_COLS} FROM record_shares s \
             JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id WHERE s.id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The shares of a record, oldest first.
    pub async fn list_shares(&mut self, record_id: Uuid) -> Result<Vec<ShareRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {SHARE_COLS} FROM record_shares s \
             JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id \
             WHERE s.record_id = $1 ORDER BY s.shared_at, s.id"
        ))
        .bind(record_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Revokes the share of `user_id`; `false` when there was none.
    pub async fn delete_share(
        &mut self,
        record_id: Uuid,
        user_id: Uuid,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query("DELETE FROM record_shares WHERE record_id = $1 AND user_id = $2")
            .bind(record_id)
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    /// Serializes writers of one object's rule set until the transaction ends (the cap check and
    /// the insert must not race).
    pub async fn lock_rules(&mut self, object_id: Uuid) -> Result<(), StoreError> {
        let name = format!("sharing-rules:{}:{object_id}", self.tenant_id);
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(name)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    pub async fn count_rules(&mut self, object_id: Uuid) -> Result<i64, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT count(*) FROM sharing_rules WHERE object_id = $1")
                .bind(object_id)
                .fetch_one(&mut **self)
                .await?,
        )
    }

    pub async fn insert_rule(&mut self, rule: &NewRule<'_>) -> Result<RuleRow, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO sharing_rules (id, tenant_id, object_id, name, criteria, target_type, \
             target_user_id, target_role_id, access_level, created_by) \
             VALUES ($1, $2, $3, $4, $5::text::jsonb, $6, $7, $8, $9, $10)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(rule.object_id)
        .bind(rule.name)
        .bind(rule.criteria.to_string())
        .bind(rule.target_type)
        .bind(rule.target_user_id)
        .bind(rule.target_role_id)
        .bind(rule.access_level)
        .bind(rule.created_by)
        .execute(&mut **self)
        .await?;
        self.find_rule(rule.object_id, id, false)
            .await?
            .ok_or(StoreError::Db(sqlx::Error::RowNotFound))
    }

    /// The rule `id` of THIS object (a rule of another object is not found, TS never checked).
    pub async fn find_rule(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        lock: bool,
    ) -> Result<Option<RuleRow>, StoreError> {
        let lock = if lock { " FOR UPDATE OF sr" } else { "" };
        Ok(sqlx::query_as(&format!(
            "SELECT {RULE_COLS} FROM {RULE_FROM} \
             WHERE sr.object_id = $1 AND sr.id = $2{lock}"
        ))
        .bind(object_id)
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The rules of the object, oldest first (inactive ones too).
    pub async fn list_rules(&mut self, object_id: Uuid) -> Result<Vec<RuleRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RULE_COLS} FROM {RULE_FROM} WHERE sr.object_id = $1 \
             ORDER BY sr.created_at, sr.id"
        ))
        .bind(object_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Replaces every editable member of the rule (the caller merged the patch into `rule`).
    pub async fn update_rule(
        &mut self,
        id: Uuid,
        rule: &NewRule<'_>,
        active: bool,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE sharing_rules SET name = $2, criteria = $3::text::jsonb, target_type = $4, \
             target_user_id = $5, target_role_id = $6, access_level = $7, active = $8, \
             updated_at = greatest(now(), created_at) WHERE id = $1",
        )
        .bind(id)
        .bind(rule.name)
        .bind(rule.criteria.to_string())
        .bind(rule.target_type)
        .bind(rule.target_user_id)
        .bind(rule.target_role_id)
        .bind(rule.access_level)
        .bind(active)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn delete_rule(&mut self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM sharing_rules WHERE id = $1")
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }
}

impl TenantTx {
    /// One `delete` audit row per sharing rule that targets the role, before the role delete
    /// cascades them away (T24); same shape as the rule routes' audit (`target_type`
    /// `sharing_rule`, `record_id` = the rule id, the old wire snapshot).
    pub(crate) async fn audit_rules_targeting_role(
        &mut self,
        role_id: Uuid,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        let targets: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "SELECT id, object_id FROM sharing_rules WHERE target_role_id = $1 \
             ORDER BY id FOR UPDATE",
        )
        .bind(role_id)
        .fetch_all(&mut **self)
        .await?;
        for (rule_id, object_id) in targets {
            let (Some(object), Some(rule)) = (
                self.find_object(object_id, false).await?,
                self.find_rule(object_id, rule_id, false).await?,
            ) else {
                // Both rows exist (FK, row locks held): failing beats an unaudited cascade.
                return Err(StoreError::Db(sqlx::Error::RowNotFound));
            };
            self.insert_audit(&crate::custom_objects::AuditEntry {
                record_id: rule_id,
                object_id,
                target_type: "sharing_rule",
                operation: "delete",
                old_value: serde_json::to_value(rule.dto(&object.api_name)).ok(),
                new_value: None,
                actor: Some(actor),
                object_version: object.version,
            })
            .await?;
        }
        Ok(())
    }
}
