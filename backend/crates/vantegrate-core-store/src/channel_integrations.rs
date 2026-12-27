//! Channel integrations (T69, migration 0027, ADR-0001 D53): the lines of a tenant and its
//! provider credentials. Line changes append one `setup_audit_trail` row in the change's own
//! transaction. The credentials are NOT stored here any more (AGENTS.md rule 8, migration 0081):
//! they are `external_credentials` rows (`meta_cloud_access_token`, ...) and their audit is that
//! table's (label and last 4, never the value or the ciphertext).
//!
//! [`TenantTx::load_channel_credentials`] is the only place channel secrets are decrypted (T63 verifies
//! webhook signatures with it, T66 sends with it). Callers must not log what it returns.
//! [`Store::resolve_channel_line`] is the one lookup that runs before a tenant context exists.

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::external_credentials::AUTH_TYPE_BEARER;

use crate::secrets::{ChannelSecret, SecretKeys, SecretsError};
use crate::setup_audit::SetupAuditEntry;
use crate::{Store, StoreError, TenantTx, new_id};

/// WhatsApp through the Meta Cloud API (S39).
pub const PROVIDER_META_CLOUD: &str = "meta_cloud";
/// The web chat of the company (S32): its own, with no credential.
pub const PROVIDER_WEB: &str = "web";
/// Credential kinds a provider can hold (mirrors the CHECK of migration 0027).
pub const SECRET_KINDS: [&str; 3] = ["access_token", "app_secret", "verify_token"];
pub(crate) const SECTION: &str = "channel_integrations";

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
    /// WhatsApp account (WABA) id.
    pub account_id: Option<String>,
    /// `external_credentials` key; `None` = the tenant's `meta_cloud_access_token`.
    pub access_token_credential: Option<String>,
    /// `external_credentials` key; `None` = the tenant's `meta_cloud_app_secret`.
    pub app_secret_credential: Option<String>,
    /// The number and name customers see, as Meta last reported them.
    pub customer_phone: Option<String>,
    pub verified_name: Option<String>,
    pub connected_at: Option<DateTime<Utc>>,
    pub first_message_at: Option<DateTime<Utc>>,
    /// When Meta refused the access key the line uses.
    pub key_rejected_at: Option<DateTime<Utc>>,
    /// That key changed and Meta has not accepted it since.
    pub key_unproven: bool,
    /// Existed before lines were connected from here (migration 0111).
    pub predates_connect: bool,
    /// `assistant` or `people`.
    pub responder: String,
    /// The colour of a web chat line; `None` = the platform's.
    pub accent_color: Option<String>,
    /// A web chat line with at least one authorized site.
    pub has_sites: bool,
    /// The last connection got no answer from Meta and nothing has settled it since.
    pub connection_unconfirmed: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// What an operation on a line leaves behind; `Default` changes nothing.
#[derive(Debug, Default)]
pub struct LineConnection<'a> {
    pub is_active: Option<bool>,
    pub customer_phone: Option<&'a str>,
    pub verified_name: Option<&'a str>,
    /// Forget what said the line was working.
    pub forget: bool,
    /// Meta holds our address for this number.
    pub connected: bool,
    /// Meta may or may not have applied the change.
    pub unconfirmed: bool,
}

pub(crate) const LINE_COLUMNS: &str = "id, channel, provider, external_line_id, display_name, is_active, \
    account_id, access_token_credential, app_secret_credential, customer_phone, verified_name, \
    connected_at, first_message_at, key_unproven, predates_connect, responder, accent_color, connection_unconfirmed, created_at, updated_at, \
    (SELECT c.rejected_at FROM external_credentials c \
       WHERE c.tenant_id = channel_lines.tenant_id AND channel_lines.channel = 'Whatsapp' \
         AND c.provider = COALESCE(channel_lines.access_token_credential, 'meta_cloud_access_token') \
    ) AS key_rejected_at, \
    EXISTS (SELECT 1 FROM channel_line_sites s \
       WHERE s.tenant_id = channel_lines.tenant_id AND s.line_id = channel_lines.id \
    ) AS has_sites";

impl ChannelLine {
    /// Whether it can talk to Meta.
    pub fn sends_meta(&self) -> bool {
        self.provider == PROVIDER_META_CLOUD && self.is_active
    }

    /// `pending` (not connected), `working` or `rejected` (Meta refused the key). A web chat
    /// works while it is on and has a site to appear on.
    pub fn state(&self) -> &'static str {
        if !self.is_active {
            "pending"
        } else if self.provider == PROVIDER_WEB {
            if self.has_sites { "working" } else { "pending" }
        } else if self.key_rejected_at.is_some() {
            "rejected"
        } else if !(self.key_unproven && self.channel == "Whatsapp")
            && (self.predates_connect
                || self.connected_at.is_some()
                || self.first_message_at.is_some())
        {
            "working"
        } else {
            "pending"
        }
    }
}

/// Why no single line stands for a chat with none recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoOnlyLine {
    NoneActive,
    SeveralActive,
}

/// The tenant's only active WhatsApp line.
pub fn only_whatsapp_line(lines: &[ChannelLine]) -> Result<&ChannelLine, NoOnlyLine> {
    let mut active = lines
        .iter()
        .filter(|l| l.channel == "Whatsapp" && l.sends_meta());
    match (active.next(), active.next()) {
        (Some(line), None) => Ok(line),
        (None, _) => Err(NoOnlyLine::NoneActive),
        _ => Err(NoOnlyLine::SeveralActive),
    }
}

fn snapshot(l: &ChannelLine) -> serde_json::Value {
    let mut all = json!({
        "channel": l.channel,
        "provider": l.provider,
        "externalLineId": l.external_line_id,
        "displayName": l.display_name,
        "isActive": l.is_active,
        "accountId": l.account_id,
        "accessTokenCredential": l.access_token_credential,
        "appSecretCredential": l.app_secret_credential,
        "responder": l.responder,
    });
    if l.provider == PROVIDER_WEB {
        all["accentColor"] = json!(l.accent_color);
    }
    all
}

pub struct NewChannelLine<'a> {
    pub channel: &'a str,
    pub external_line_id: &'a str,
    pub display_name: &'a str,
    pub account_id: Option<&'a str>,
    pub access_token_credential: Option<&'a str>,
    pub app_secret_credential: Option<&'a str>,
}

#[allow(clippy::large_enum_variant)] // one short-lived value per request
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
    /// The inner `None` clears.
    pub account_id: Option<Option<&'a str>>,
    pub access_token_credential: Option<Option<&'a str>>,
    pub app_secret_credential: Option<Option<&'a str>>,
    pub responder: Option<&'a str>,
    /// The inner `None` goes back to the platform's colour. Web chat lines only.
    pub accent_color: Option<Option<&'a str>>,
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
    /// Serializes line writes with the changes that depend on which lines name a credential.
    pub async fn lock_channel_integrations(&mut self) -> Result<(), StoreError> {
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

    /// Creates a line and audits it: of provider `web` for the web chat, else of the Meta Cloud. Inputs are validated by the
    /// caller (the CHECKs are the backstop).
    pub async fn create_channel_line(
        &mut self,
        new: &NewChannelLine<'_>,
        actor: Uuid,
    ) -> Result<CreateLine, StoreError> {
        let row: Option<ChannelLine> = sqlx::query_as(&format!(
            "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name, \
                account_id, access_token_credential, app_secret_credential) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING {LINE_COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(new.channel)
        .bind(if new.channel == "Web" {
            PROVIDER_WEB
        } else {
            PROVIDER_META_CLOUD
        })
        .bind(new.external_line_id)
        .bind(new.display_name)
        .bind(new.account_id)
        .bind(new.access_token_credential)
        .bind(new.app_secret_credential)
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
        let account = changes.account_id.unwrap_or(before.account_id.as_deref());
        let token = changes
            .access_token_credential
            .unwrap_or(before.access_token_credential.as_deref());
        let secret = changes
            .app_secret_credential
            .unwrap_or(before.app_secret_credential.as_deref());
        let responder = changes.responder.unwrap_or(&before.responder);
        let accent = changes
            .accent_color
            .unwrap_or(before.accent_color.as_deref());
        if name == before.display_name
            && active == before.is_active
            && account == before.account_id.as_deref()
            && token == before.access_token_credential.as_deref()
            && secret == before.app_secret_credential.as_deref()
            && responder == before.responder
            && accent == before.accent_color.as_deref()
        {
            return Ok(Some(before));
        }
        let after: ChannelLine = sqlx::query_as(&format!(
            "UPDATE channel_lines SET display_name = $2, is_active = $3, account_id = $4, \
               access_token_credential = $5, app_secret_credential = $6, \
               key_unproven = key_unproven OR access_token_credential IS DISTINCT FROM $5, \
               responder = $7, accent_color = $8, \
               updated_at = clock_timestamp() WHERE id = $1 RETURNING {LINE_COLUMNS}"
        ))
        .bind(id)
        .bind(name)
        .bind(active)
        .bind(account)
        .bind(token)
        .bind(secret)
        .bind(responder)
        .bind(accent)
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

    pub async fn channel_line(&mut self, id: Uuid) -> Result<Option<ChannelLine>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {LINE_COLUMNS} FROM channel_lines WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Takes the line for one operation; `false` while another one holds it. It lapses after
    /// `seconds`, so a process that dies does not keep the line.
    pub async fn claim_channel_line(
        &mut self,
        id: Uuid,
        operation: Uuid,
        seconds: f64,
        blocks_edits: bool,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE channel_lines SET operation_id = $2, operation_blocks_edits = $4, \
               operation_until = clock_timestamp() + make_interval(secs => $3) \
             WHERE id = $1 AND (operation_until IS NULL OR operation_until < clock_timestamp())",
        )
        .bind(id)
        .bind(operation)
        .bind(seconds)
        .bind(blocks_edits)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Whether an operation holds the line that edits of what it reads must wait for. Call it
    /// after [`Self::lock_channel_integrations`], the lock a claim takes.
    pub async fn channel_line_held(&mut self, id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM channel_lines WHERE id = $1 \
               AND operation_blocks_edits AND operation_until > clock_timestamp())",
        )
        .bind(id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Whether the line of the customer's last message is attended only by people. The line stays
    /// share-locked until the transaction ends, so a change of who answers commits after what this
    /// decision writes.
    pub async fn chat_waits_for_people(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<bool, StoreError> {
        let responder: Option<String> = sqlx::query_scalar(
            "SELECT l.responder FROM channel_lines l JOIN console_conversations c \
               ON c.channel_line_id = l.id AND c.tenant_id = l.tenant_id \
             WHERE c.id = $1 FOR SHARE OF l",
        )
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(responder.as_deref() == Some("people"))
    }

    pub async fn release_channel_line(
        &mut self,
        id: Uuid,
        operation: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE channel_lines SET operation_id = NULL, operation_until = NULL \
             WHERE id = $1 AND operation_id = $2",
        )
        .bind(id)
        .bind(operation)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Writes nothing once another operation holds the line.
    pub async fn set_channel_line_connection(
        &mut self,
        id: Uuid,
        operation: Uuid,
        change: &LineConnection<'_>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE channel_lines SET is_active = COALESCE($3, is_active), \
               customer_phone = COALESCE($4, customer_phone), \
               verified_name = COALESCE($5, verified_name), \
               connected_at = CASE WHEN $6 THEN NULL \
                 WHEN $7 THEN COALESCE(connected_at, clock_timestamp()) ELSE connected_at END, \
               first_message_at = CASE WHEN $6 THEN NULL ELSE first_message_at END, \
               predates_connect = predates_connect AND NOT ($6 OR $7), \
               connection_unconfirmed = \
                 CASE WHEN $8 THEN true WHEN $6 OR $7 THEN false ELSE connection_unconfirmed END, \
               updated_at = clock_timestamp() \
             WHERE id = $1 AND operation_id = $2",
        )
        .bind(id)
        .bind(operation)
        .bind(change.is_active)
        .bind(change.customer_phone)
        .bind(change.verified_name)
        .bind(change.forget)
        .bind(change.connected)
        .bind(change.unconfirmed)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// What Meta said about the access key a line names (`None`: the company's) in a call whose
    /// key was read at `at`. It holds for every line using that key; an answer older than the
    /// newest one, or than a change of the key, changes nothing.
    pub async fn record_channel_key(
        &mut self,
        named: Option<&str>,
        at: DateTime<Utc>,
        rejected: bool,
    ) -> Result<(), StoreError> {
        let key = named.map_or_else(
            || external_key(PROVIDER_META_CLOUD, "access_token"),
            str::to_string,
        );
        let newest = sqlx::query(
            "UPDATE external_credentials SET checked_at = $3, \
               rejected_at = CASE WHEN $4 THEN COALESCE(rejected_at, $3) END \
             WHERE tenant_id = $1 AND provider = $2 AND (checked_at IS NULL OR checked_at <= $3)",
        )
        .bind(self.tenant_id)
        .bind(&key)
        .bind(at)
        .bind(rejected)
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1;
        if newest && !rejected {
            sqlx::query(
                "UPDATE channel_lines SET key_unproven = false WHERE key_unproven \
                   AND COALESCE(access_token_credential, 'meta_cloud_access_token') = $1",
            )
            .bind(&key)
            .execute(&mut **self)
            .await?;
        }
        Ok(())
    }

    /// A message of a customer reached the line: the message keeps it (once, whether or not the
    /// chat moved to it).
    pub async fn record_channel_line_message(
        &mut self,
        id: Uuid,
        message_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE console_messages SET channel_line_id = $2 \
             WHERE id = $1 AND channel_line_id IS NULL",
        )
        .bind(message_id)
        .bind(id)
        .execute(&mut **self)
        .await?;
        sqlx::query(
            "UPDATE channel_lines SET first_message_at = clock_timestamp(), \
               connection_unconfirmed = false \
             WHERE id = $1 AND is_active AND first_message_at IS NULL",
        )
        .bind(id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// One audit row for an operation with Meta; `after` holds results, never a secret.
    pub async fn audit_channel_line(
        &mut self,
        id: Uuid,
        action: &str,
        after: &serde_json::Value,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action,
            section: SECTION,
            target_type: "channel_line",
            target_key: &id.to_string(),
            before: None,
            after: Some(after),
        })
        .await
    }

    /// Which credentials the tenant stored for `provider` (kind + last 4; never a value). They live
    /// in `external_credentials` under [`external_key`].
    pub async fn channel_credential_statuses(
        &mut self,
        provider: &str,
    ) -> Result<Vec<CredentialStatus>, StoreError> {
        let keys: Vec<String> = SECRET_KINDS
            .iter()
            .map(|k| external_key(provider, k))
            .collect();
        let rows: Vec<(String, String, DateTime<Utc>)> = sqlx::query_as(
            "SELECT provider, last4, updated_at FROM external_credentials \
             WHERE tenant_id = $1 AND provider = ANY($2)",
        )
        .bind(self.tenant_id)
        .bind(&keys)
        .fetch_all(&mut **self)
        .await?;
        Ok(SECRET_KINDS
            .iter()
            .filter_map(|kind| {
                let key = external_key(provider, kind);
                rows.iter()
                    .find(|(p, ..)| *p == key)
                    .map(|(_, last4, updated_at)| CredentialStatus {
                        kind: (*kind).to_string(),
                        fingerprint: last4.clone(),
                        updated_at: *updated_at,
                    })
            })
            .collect())
    }

    /// Seals and stores one credential in `external_credentials` (replacing the previous one) and
    /// audits it there (label and last 4 only). Returns the stored status. `value` is validated by
    /// the caller; the caller also checks `tool.external-credentials:execute`.
    pub async fn put_channel_credential(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
        kind: &str,
        value: &str,
        actor: Uuid,
    ) -> Result<CredentialStatus, CredentialsError> {
        let key = external_key(provider, kind);
        let status = self
            .put_external_credential(keys, &key, external_label(kind), value, actor)
            .await?;
        Ok(CredentialStatus {
            kind: kind.to_string(),
            fingerprint: status.last4,
            updated_at: status.updated_at,
        })
    }

    /// The `kind` secret a line uses: the credential it names, else the tenant's own. A named
    /// credential that is not a `bearer` one or does not open is an error, never the tenant's.
    pub async fn load_line_secret(
        &mut self,
        keys: &SecretKeys,
        named: Option<&str>,
        kind: &str,
    ) -> Result<Option<ChannelSecret>, CredentialsError> {
        let Some(named) = named else {
            return self
                .load_external_credential(keys, &external_key(PROVIDER_META_CLOUD, kind))
                .await;
        };
        if !self.is_bearer_credential(named).await? {
            return Err(SecretsError::Open.into());
        }
        match self.load_external_credential(keys, named).await? {
            Some(secret) => Ok(Some(secret)),
            None => Err(SecretsError::Open.into()),
        }
    }

    /// Whether the tenant has a credential `key` that carries a single secret.
    pub async fn is_bearer_credential(&mut self, key: &str) -> Result<bool, StoreError> {
        Ok(self
            .external_credential_statuses()
            .await?
            .iter()
            .any(|s| s.provider == key && s.auth_type == AUTH_TYPE_BEARER))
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
        Ok(ChannelCredentials {
            access_token: self
                .load_external_credential(keys, &external_key(provider, "access_token"))
                .await?,
            app_secret: self
                .load_external_credential(keys, &external_key(provider, "app_secret"))
                .await?,
            verify_token: self
                .load_external_credential(keys, &external_key(provider, "verify_token"))
                .await?,
        })
    }
}

/// The `external_credentials` key of one channel credential (`meta_cloud_app_secret`): how the
/// channel integration references it (migration 0081).
pub fn external_key(provider: &str, kind: &str) -> String {
    format!("{provider}_{kind}")
}

fn external_label(kind: &str) -> &'static str {
    match kind {
        "access_token" => "Meta WhatsApp: token de acceso",
        "app_secret" => "Meta WhatsApp: secreto de la app",
        _ => "Meta WhatsApp: token de verificación",
    }
}
