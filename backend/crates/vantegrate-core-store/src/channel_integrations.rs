//! Channel integrations (T69, migration 0027, ADR-0001 D53): the provider lines of a tenant and
//! its encrypted provider credentials. Line and credential changes append one
//! `setup_audit_trail` row in the change's own transaction; the audit of a credential carries only
//! its kind and fingerprint (last 4 characters), never the value or the ciphertext.
//!
//! [`TenantTx::load_channel_credentials`] is the only place secrets are decrypted (T63 verifies
//! webhook signatures with it, T66 sends with it). Callers must not log what it returns.
//! [`Store::resolve_channel_line`] is the one lookup that runs before a tenant context exists.

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::secrets::{ChannelSecret, Sealed, SecretKeys, SecretsError, fingerprint};
use crate::setup_audit::SetupAuditEntry;
use crate::{Store, StoreError, TenantTx, new_id};

/// The only provider so far: WhatsApp through the Meta Cloud API (S39).
pub const PROVIDER_META_CLOUD: &str = "meta_cloud";
/// Credential kinds a provider can hold (mirrors the CHECK of migration 0027).
pub const SECRET_KINDS: [&str; 3] = ["access_token", "app_secret", "verify_token"];
const SECTION: &str = "channel_integrations";

#[derive(Debug, thiserror::Error)]
pub enum CredentialsError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Secrets(#[from] SecretsError),
}

impl From<sqlx::Error> for CredentialsError {
    fn from(e: sqlx::Error) -> Self {
        Self::Store(e.into())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChannelLine {
    pub id: Uuid,
    pub channel: String,
    pub provider: String,
    pub external_line_id: String,
    pub display_name: String,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const LINE_COLUMNS: &str =
    "id, channel, provider, external_line_id, display_name, is_active, created_at, updated_at";

fn snapshot(l: &ChannelLine) -> serde_json::Value {
    json!({
        "channel": l.channel,
        "provider": l.provider,
        "externalLineId": l.external_line_id,
        "displayName": l.display_name,
        "isActive": l.is_active,
    })
}

pub struct NewChannelLine<'a> {
    pub channel: &'a str,
    pub external_line_id: &'a str,
    pub display_name: &'a str,
}

pub enum CreateLine {
    Created(ChannelLine),
    /// `(tenant, channel, line)` or the provider line itself (of any tenant) already exists.
    /// Which one is deliberately not said: the caller must not learn who owns a foreign line.
    Duplicate,
}

/// Fields of a line a PATCH may change (`None` = leave as is).
#[derive(Default)]
pub struct LineChanges<'a> {
    pub display_name: Option<&'a str>,
    pub is_active: Option<bool>,
}

/// What the admin may know about a stored credential.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct CredentialStatus {
    pub kind: String,
    pub fingerprint: String,
    pub updated_at: DateTime<Utc>,
}

/// The decrypted credentials of one provider. `Debug` is redacted.
#[derive(Debug, Default, Clone)]
pub struct ChannelCredentials {
    pub access_token: Option<ChannelSecret>,
    pub app_secret: Option<ChannelSecret>,
    pub verify_token: Option<ChannelSecret>,
}

/// Owner of a provider line, as the webhook path needs it (and nothing more).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedLine {
    pub tenant_id: Uuid,
    pub line_id: Uuid,
}

impl Store {
    /// Finds the tenant that owns an ACTIVE line by `(provider, external_line_id)` before any
    /// tenant context exists (Meta's webhook only carries the `phone_number_id`). Goes through the
    /// SECURITY DEFINER function `resolve_channel_line` (migration 0027): it returns the tenant
    /// and line ids only; everything else is read afterwards inside that tenant's transaction.
    pub async fn resolve_channel_line(
        &self,
        provider: &str,
        external_line_id: &str,
    ) -> Result<Option<ResolvedLine>, StoreError> {
        let row: Option<(Uuid, Uuid)> =
            sqlx::query_as("SELECT tenant_id, line_id FROM resolve_channel_line($1, $2)")
                .bind(provider)
                .bind(external_line_id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.map(|(tenant_id, line_id)| ResolvedLine { tenant_id, line_id }))
    }
}

impl TenantTx {
    async fn lock_channel_integrations(&mut self) -> Result<(), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('channel-integrations:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Every line of the tenant (inactive included), oldest first.
    pub async fn list_channel_lines(&mut self) -> Result<Vec<ChannelLine>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {LINE_COLUMNS} FROM channel_lines ORDER BY created_at, id"
        ))
        .fetch_all(&mut **self)
        .await?)
    }

    /// Creates a line of the Meta Cloud provider and audits it. Inputs are validated by the
    /// caller (the CHECKs are the backstop).
    pub async fn create_channel_line(
        &mut self,
        new: &NewChannelLine<'_>,
        actor: Uuid,
    ) -> Result<CreateLine, StoreError> {
        let row: Option<ChannelLine> = sqlx::query_as(&format!(
            "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING {LINE_COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(new.channel)
        .bind(PROVIDER_META_CLOUD)
        .bind(new.external_line_id)
        .bind(new.display_name)
        .fetch_optional(&mut **self)
        .await?;
        let Some(line) = row else {
            return Ok(CreateLine::Duplicate);
        };
        let after = snapshot(&line);
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "create",
            section: SECTION,
            target_type: "channel_line",
            target_key: &line.id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await?;
        Ok(CreateLine::Created(line))
    }

    /// Applies `changes` to a line. `None` = no such line. A change that alters nothing writes
    /// nothing (no row touched, no audit row).
    pub async fn update_channel_line(
        &mut self,
        id: Uuid,
        changes: &LineChanges<'_>,
        actor: Uuid,
    ) -> Result<Option<ChannelLine>, StoreError> {
        self.lock_channel_integrations().await?;
        let before: Option<ChannelLine> = sqlx::query_as(&format!(
            "SELECT {LINE_COLUMNS} FROM channel_lines WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(before) = before else {
            return Ok(None);
        };
        let name = changes.display_name.unwrap_or(&before.display_name);
        let active = changes.is_active.unwrap_or(before.is_active);
        if name == before.display_name && active == before.is_active {
            return Ok(Some(before));
        }
        let after: ChannelLine = sqlx::query_as(&format!(
            "UPDATE channel_lines SET display_name = $2, is_active = $3, \
               updated_at = clock_timestamp() WHERE id = $1 RETURNING {LINE_COLUMNS}"
        ))
        .bind(id)
        .bind(name)
        .bind(active)
        .fetch_one(&mut **self)
        .await?;
        let (old, new) = (snapshot(&before), snapshot(&after));
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "channel_line",
            target_key: &id.to_string(),
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(Some(after))
    }

    /// Which credentials the tenant stored for `provider` (kind + fingerprint; never a value).
    pub async fn channel_credential_statuses(
        &mut self,
        provider: &str,
    ) -> Result<Vec<CredentialStatus>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT kind, fingerprint, updated_at FROM channel_credentials \
             WHERE provider = $1 ORDER BY kind",
        )
        .bind(provider)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Seals and stores one credential (replacing the previous one) and audits it with the kind
    /// and fingerprint only. Returns the stored status. `value` is validated by the caller.
    pub async fn put_channel_credential(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
        kind: &str,
        value: &str,
        actor: Uuid,
    ) -> Result<CredentialStatus, CredentialsError> {
        let sealed = keys.seal(self.tenant_id, provider, kind, value)?;
        let print = fingerprint(value);
        self.lock_channel_integrations().await?;
        let had: Option<String> = sqlx::query_scalar(
            "SELECT fingerprint FROM channel_credentials WHERE provider = $1 AND kind = $2",
        )
        .bind(provider)
        .bind(kind)
        .fetch_optional(&mut **self)
        .await?;
        let status: CredentialStatus = sqlx::query_as(
            "INSERT INTO channel_credentials \
               (tenant_id, provider, kind, ciphertext, nonce, key_id, fingerprint) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (tenant_id, provider, kind) DO UPDATE SET \
               ciphertext = EXCLUDED.ciphertext, nonce = EXCLUDED.nonce, \
               key_id = EXCLUDED.key_id, fingerprint = EXCLUDED.fingerprint, \
               updated_at = clock_timestamp() \
             RETURNING kind, fingerprint, updated_at",
        )
        .bind(self.tenant_id)
        .bind(provider)
        .bind(kind)
        .bind(&sealed.ciphertext)
        .bind(&sealed.nonce)
        .bind(&sealed.key_id)
        .bind(&print)
        .fetch_one(&mut **self)
        .await?;
        let before = had.map(|f| json!({ "kind": kind, "fingerprint": f }));
        let after = json!({ "kind": kind, "fingerprint": print });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: if before.is_some() { "update" } else { "create" },
            section: SECTION,
            target_type: "channel_credential",
            target_key: &format!("{provider}/{kind}"),
            before: before.as_ref(),
            after: Some(&after),
        })
        .await?;
        Ok(status)
    }

    /// Decrypts every stored credential of `provider` for this tenant (T63/T66). A kind the
    /// tenant never set is `None`; a row that does not authenticate (wrong master key, unknown
    /// key id, moved between tenants or kinds) is an error, never a silent `None`.
    /// The result must not be logged.
    pub async fn load_channel_credentials(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
    ) -> Result<ChannelCredentials, CredentialsError> {
        #[derive(FromRow)]
        struct Row {
            kind: String,
            ciphertext: Vec<u8>,
            nonce: Vec<u8>,
            key_id: String,
        }
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT kind, ciphertext, nonce, key_id FROM channel_credentials WHERE provider = $1",
        )
        .bind(provider)
        .fetch_all(&mut **self)
        .await?;
        let mut out = ChannelCredentials::default();
        for r in rows {
            let sealed = Sealed {
                ciphertext: r.ciphertext,
                nonce: r.nonce,
                key_id: r.key_id,
            };
            let secret = keys.open(self.tenant_id, provider, &r.kind, &sealed)?;
            match r.kind.as_str() {
                "access_token" => out.access_token = Some(secret),
                "app_secret" => out.app_secret = Some(secret),
                "verify_token" => out.verify_token = Some(secret),
                _ => {}
            }
        }
        Ok(out)
    }
}
