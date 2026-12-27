//! External credentials of a tenant (S12 of vantios-knowledge + migration 0073, table
//! `external_credentials`): encrypted, write-only secrets for external services (OpenRouter and
//! custom integrations). Sealed with AES-256-GCM (`crate::secrets`, associated data
//! `tenant_id|provider|api_key`), never stored or returned in plaintext.
//! Every change appends one `setup_audit_trail` row (section `external_credentials`) in its own
//! transaction carrying metadata and `last4` only — never the secret.

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::external_credentials::{
    AUTH_TYPE_BEARER, CREDENTIAL_TOOLS, OPENROUTER_BASE_URL, PROVIDER_OPENROUTER,
};
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::channel_integrations::CredentialsError;
use crate::secrets::{ChannelSecret, Sealed, SecretKeys, fingerprint};
use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

const SECTION: &str = "external_credentials";
const TARGET_TYPE: &str = "external_credential";
/// The `kind` of the associated data of the ciphertext (the `provider` is the credential's own).
const AAD_KIND: &str = "api_key";
const AAD_PREVIOUS: &str = "previous";

/// What the administrator may know about a stored credential.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ExternalCredentialStatus {
    pub provider: String,
    pub label: String,
    pub auth_type: String,
    pub header_name: Option<String>,
    pub username: Option<String>,
    pub base_url: Option<String>,
    pub last4: String,
    pub validated_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

/// Validated metadata for storing/updating an external credential.
#[derive(Debug, Clone)]
pub struct ExternalCredentialInput<'a> {
    pub provider: &'a str,
    pub label: &'a str,
    pub auth_type: &'a str,
    pub header_name: Option<&'a str>,
    pub username: Option<&'a str>,
    pub base_url: Option<&'a str>,
    pub secret: &'a str,
    pub validated: bool,
}

const STATUS_COLUMNS: &str =
    "provider, label, auth_type, header_name, username, base_url, last4, validated_at, updated_at";

impl TenantTx {
    /// Grants the credential tools to every permission set holding `setup:manage` that does not have
    /// them yet (never widens or narrows an existing grant).
    pub async fn seed_credential_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in CREDENTIAL_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        Ok(())
    }

    /// The tenant's stored credentials (OpenRouter first if present, then by label/provider).
    pub async fn external_credential_statuses(
        &mut self,
    ) -> Result<Vec<ExternalCredentialStatus>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {STATUS_COLUMNS} FROM external_credentials \
             WHERE tenant_id = $1 \
             ORDER BY (provider <> 'openrouter'), lower(label), provider"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Convenience wrapper for built-in bearer credentials (keeps existing call sites & RLS tests).
    pub async fn put_external_credential(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
        label: &str,
        secret: &str,
        actor: Uuid,
    ) -> Result<ExternalCredentialStatus, CredentialsError> {
        let base_url = (provider == PROVIDER_OPENROUTER).then_some(OPENROUTER_BASE_URL);
        self.put_external_credential_full(
            keys,
            &ExternalCredentialInput {
                provider,
                label,
                auth_type: AUTH_TYPE_BEARER,
                header_name: None,
                username: None,
                base_url,
                secret,
                validated: provider == PROVIDER_OPENROUTER,
            },
            actor,
        )
        .await
    }

    /// Seals and stores an external credential (creating or replacing it) and writes an audit row
    /// containing metadata and `last4` only.
    pub async fn put_external_credential_full(
        &mut self,
        keys: &SecretKeys,
        input: &ExternalCredentialInput<'_>,
        actor: Uuid,
    ) -> Result<ExternalCredentialStatus, CredentialsError> {
        let sealed = keys.seal(self.tenant_id, input.provider, AAD_KIND, input.secret)?;
        let last4 = fingerprint(input.secret);
        let before = self
            .external_credential_statuses()
            .await?
            .into_iter()
            .find(|s| s.provider == input.provider);
        let status: ExternalCredentialStatus = sqlx::query_as(&format!(
            "INSERT INTO external_credentials \
               (tenant_id, provider, label, auth_type, header_name, username, base_url, \
                ciphertext, nonce, key_id, last4, validated_at, created_by, updated_by, checked_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, \
                     CASE WHEN $12 THEN clock_timestamp() ELSE NULL END, $13, $13, $14) \
             ON CONFLICT (tenant_id, provider) DO UPDATE SET \
               label = EXCLUDED.label, auth_type = EXCLUDED.auth_type, \
               header_name = EXCLUDED.header_name, username = EXCLUDED.username, \
               base_url = EXCLUDED.base_url, ciphertext = EXCLUDED.ciphertext, \
               nonce = EXCLUDED.nonce, key_id = EXCLUDED.key_id, last4 = EXCLUDED.last4, \
               validated_at = EXCLUDED.validated_at, updated_at = clock_timestamp(), \
               updated_by = EXCLUDED.updated_by, seal_provider = NULL, seal_kind = NULL, \
               rejected_at = NULL, checked_at = EXCLUDED.checked_at, previous_ciphertext = NULL, \
               previous_nonce = NULL, previous_key_id = NULL, previous_until = NULL \
             RETURNING {STATUS_COLUMNS}"
        ))
        .bind(self.tenant_id)
        .bind(input.provider)
        .bind(input.label)
        .bind(input.auth_type)
        .bind(input.header_name)
        .bind(input.username)
        .bind(input.base_url)
        .bind(&sealed.ciphertext)
        .bind(&sealed.nonce)
        .bind(&sealed.key_id)
        .bind(&last4)
        .bind(input.validated)
        .bind(actor)
        .bind(Utc::now())
        .fetch_one(&mut **self)
        .await?;
        // A new value is not proven by what the old one did.
        sqlx::query(
            "UPDATE channel_lines SET key_unproven = true \
             WHERE COALESCE(access_token_credential, 'meta_cloud_access_token') = $1",
        )
        .bind(input.provider)
        .execute(&mut **self)
        .await?;
        let before = before.map(|b| json!({ "label": b.label, "last4": b.last4 }));
        let after = json!({ "label": input.label, "last4": last4 });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: if before.is_some() { "update" } else { "create" },
            section: SECTION,
            target_type: TARGET_TYPE,
            target_key: input.provider,
            before: before.as_ref(),
            after: Some(&after),
        })
        .await?;
        Ok(status)
    }

    /// Keeps the value `provider` had before its last write, to be accepted for one hour more.
    pub async fn keep_previous_secret(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
        secret: &str,
    ) -> Result<(), CredentialsError> {
        let sealed = keys.seal(self.tenant_id, provider, AAD_PREVIOUS, secret)?;
        sqlx::query(
            "UPDATE external_credentials SET previous_ciphertext = $3, previous_nonce = $4, \
               previous_key_id = $5, previous_until = clock_timestamp() + interval '1 hour' \
             WHERE tenant_id = $1 AND provider = $2",
        )
        .bind(self.tenant_id)
        .bind(provider)
        .bind(&sealed.ciphertext)
        .bind(&sealed.nonce)
        .bind(&sealed.key_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The previous value of `provider` while it is still accepted.
    pub async fn load_previous_secret(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
    ) -> Result<Option<ChannelSecret>, CredentialsError> {
        let row: Option<(Vec<u8>, Vec<u8>, String)> = sqlx::query_as(
            "SELECT previous_ciphertext, previous_nonce, previous_key_id FROM external_credentials \
             WHERE tenant_id = $1 AND provider = $2 AND previous_until > clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(provider)
        .fetch_optional(&mut **self)
        .await?;
        let Some((ciphertext, nonce, key_id)) = row else {
            return Ok(None);
        };
        let sealed = Sealed {
            ciphertext,
            nonce,
            key_id,
        };
        Ok(Some(keys.open(
            self.tenant_id,
            provider,
            AAD_PREVIOUS,
            &sealed,
        )?))
    }

    /// Removes the credential of `provider`. Returns whether there was one; removing nothing
    /// writes nothing.
    pub async fn delete_external_credential(
        &mut self,
        provider: &str,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        let removed: Option<(String, String)> = sqlx::query_as(
            "DELETE FROM external_credentials WHERE tenant_id = $1 AND provider = $2 \
             RETURNING label, last4",
        )
        .bind(self.tenant_id)
        .bind(provider)
        .fetch_optional(&mut **self)
        .await?;
        let Some((label, last4)) = removed else {
            return Ok(false);
        };
        let before = json!({ "label": label, "last4": last4 });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "delete",
            section: SECTION,
            target_type: TARGET_TYPE,
            target_key: provider,
            before: Some(&before),
            after: None,
        })
        .await?;
        Ok(true)
    }

    /// Decrypts the tenant's credential of `provider`. `None` = it has none; a row that does not
    /// authenticate (wrong master key, unknown key id, moved to another tenant or provider) is an
    /// error, never a silent `None`. The result must not be logged.
    pub async fn load_external_credential(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
    ) -> Result<Option<ChannelSecret>, CredentialsError> {
        #[derive(FromRow)]
        struct Row {
            ciphertext: Vec<u8>,
            nonce: Vec<u8>,
            key_id: String,
            seal_provider: Option<String>,
            seal_kind: Option<String>,
        }
        let row: Option<Row> = sqlx::query_as(
            "SELECT ciphertext, nonce, key_id, seal_provider, seal_kind FROM external_credentials \
             WHERE tenant_id = $1 AND provider = $2",
        )
        .bind(self.tenant_id)
        .bind(provider)
        .fetch_optional(&mut **self)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let sealed = Sealed {
            ciphertext: row.ciphertext,
            nonce: row.nonce,
            key_id: row.key_id,
        };
        // A value moved from `channel_credentials` (migration 0081) keeps the context it was
        // sealed under until the credential is written again.
        let (aad_provider, aad_kind) = match (&row.seal_provider, &row.seal_kind) {
            (Some(p), Some(k)) => (p.as_str(), k.as_str()),
            _ => (provider, AAD_KIND),
        };
        Ok(Some(keys.open(
            self.tenant_id,
            aad_provider,
            aad_kind,
            &sealed,
        )?))
    }
}
