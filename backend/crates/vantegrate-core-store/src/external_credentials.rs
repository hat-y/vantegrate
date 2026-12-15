//! External credentials of a tenant (S12 of vantios-knowledge, migration 0069, table
//! `external_credentials`): the secrets a client brings for the services the platform calls for it,
//! OpenRouter first. Sealed with the same cipher and master key as the channel credentials
//! (`crate::secrets`, associated data `tenant_id|provider|api_key`), never stored or returned in
//! plaintext. What the API shows is the last four characters and when the provider accepted it.
//! Every change appends one `setup_audit_trail` row (section `external_credentials`) in its own
//! transaction that carries only the provider, the label and the last four characters.
//!
//! [`TenantTx::load_external_credential`] is the only place a secret is decrypted. Callers must not
//! log what it returns.

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::external_credentials::CREDENTIAL_TOOLS;
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::channel_integrations::CredentialsError;
use crate::secrets::{ChannelSecret, Sealed, SecretKeys, fingerprint};
use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

const SECTION: &str = "external_credentials";
const TARGET_TYPE: &str = "external_credential";
/// The `kind` of the associated data of the ciphertext (the `provider` is the credential's own).
const AAD_KIND: &str = "api_key";

/// What the administrator may know about a stored credential.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ExternalCredentialStatus {
    pub provider: String,
    pub label: String,
    pub last4: String,
    pub validated_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const STATUS_COLUMNS: &str = "provider, label, last4, validated_at, updated_at";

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

    /// The tenant's credentials, by provider (never a secret).
    pub async fn external_credential_statuses(
        &mut self,
    ) -> Result<Vec<ExternalCredentialStatus>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {STATUS_COLUMNS} FROM external_credentials \
             WHERE tenant_id = $1 ORDER BY provider"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Seals and stores the credential of `provider` (replacing the previous one) and audits it with
    /// the provider, label and last four characters only. `secret` was validated by the caller
    /// against the provider just now: that instant is `validated_at`.
    pub async fn put_external_credential(
        &mut self,
        keys: &SecretKeys,
        provider: &str,
        label: &str,
        secret: &str,
        actor: Uuid,
    ) -> Result<ExternalCredentialStatus, CredentialsError> {
        let sealed = keys.seal(self.tenant_id, provider, AAD_KIND, secret)?;
        let last4 = fingerprint(secret);
        let before = self
            .external_credential_statuses()
            .await?
            .into_iter()
            .find(|s| s.provider == provider);
        let status: ExternalCredentialStatus = sqlx::query_as(&format!(
            "INSERT INTO external_credentials \
               (tenant_id, provider, label, ciphertext, nonce, key_id, last4, validated_at, \
                created_by, updated_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8, $8) \
             ON CONFLICT (tenant_id, provider) DO UPDATE SET \
               label = EXCLUDED.label, ciphertext = EXCLUDED.ciphertext, nonce = EXCLUDED.nonce, \
               key_id = EXCLUDED.key_id, last4 = EXCLUDED.last4, \
               validated_at = EXCLUDED.validated_at, updated_at = clock_timestamp(), \
               updated_by = EXCLUDED.updated_by \
             RETURNING {STATUS_COLUMNS}"
        ))
        .bind(self.tenant_id)
        .bind(provider)
        .bind(label)
        .bind(&sealed.ciphertext)
        .bind(&sealed.nonce)
        .bind(&sealed.key_id)
        .bind(&last4)
        .bind(actor)
        .fetch_one(&mut **self)
        .await?;
        let before = before.map(|b| json!({ "label": b.label, "last4": b.last4 }));
        let after = json!({ "label": label, "last4": last4 });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: if before.is_some() { "update" } else { "create" },
            section: SECTION,
            target_type: TARGET_TYPE,
            target_key: provider,
            before: before.as_ref(),
            after: Some(&after),
        })
        .await?;
        Ok(status)
    }

    /// Removes the credential of `provider` (the platform's is used again). Returns whether there
    /// was one; removing nothing writes nothing.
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

    /// Decrypts the tenant's credential of `provider`. `None` = it has none (use the platform's); a
    /// row that does not authenticate (wrong master key, unknown key id, moved to another tenant or
    /// provider) is an error, never a silent `None`. The result must not be logged.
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
        }
        let row: Option<Row> = sqlx::query_as(
            "SELECT ciphertext, nonce, key_id FROM external_credentials \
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
        Ok(Some(keys.open(
            self.tenant_id,
            provider,
            AAD_KIND,
            &sealed,
        )?))
    }
}
