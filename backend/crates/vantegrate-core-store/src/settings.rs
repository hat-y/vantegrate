//! Tenant settings (T59, migration 0025, ADR-0001 D51): the default currency. One row per tenant,
//! created by the first change; a tenant without a row has [`DEFAULT_CURRENCY`].

use serde_json::json;
use sqlx::Row;
use uuid::Uuid;
use vantegrate_core_types::settings::{
    DEFAULT_BOT_ENVIRONMENT, DEFAULT_CURRENCY, DEFAULT_TIMEZONE,
};

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

const SECTION: &str = "settings";

/// Stored company profile + logo metadata for one tenant.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompanyProfileRow {
    pub display_name: String,
    pub slug: String,
    pub legal_name: Option<String>,
    pub tax_id: Option<String>,
    pub support_email: Option<String>,
    pub website: Option<String>,
    pub timezone: String,
    pub has_logo: bool,
    pub logo_version: Option<String>,
    pub logo_width: Option<i32>,
    pub logo_height: Option<i32>,
    pub logo_content_type: Option<String>,
}

/// Validated update payload for `tenant_settings` company profile columns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompanyProfilePatch {
    pub display_name: String,
    pub legal_name: Option<String>,
    pub tax_id: Option<String>,
    pub support_email: Option<String>,
    pub website: Option<String>,
    pub timezone: String,
}

/// Stored company brand logo bytes and metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TenantBrandLogoRow {
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub width: i32,
    pub height: i32,
}

/// Validated logo bytes ready to store in `tenant_brand_logos`.
#[derive(Debug, Clone)]
pub struct NewTenantBrandLogo {
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub width: i32,
    pub height: i32,
}

fn logo_version_from_hash(sha256: &str) -> String {
    sha256.chars().take(16).collect()
}

impl TenantTx {
    /// The tenant default currency (`ARS` when it never chose one).
    pub async fn default_currency(&mut self) -> Result<String, StoreError> {
        let stored: Option<String> =
            sqlx::query_scalar("SELECT default_currency FROM tenant_settings")
                .fetch_optional(&mut **self)
                .await?;
        Ok(stored.unwrap_or_else(|| DEFAULT_CURRENCY.to_string()))
    }

    /// Sets the default currency (already validated by the caller). A change writes the row and
    /// one `setup_audit_trail` row (before/after) in this transaction; setting the value the
    /// tenant already has writes nothing. Returns whether anything changed. Serialized per tenant
    /// so the audited "before" is the value this write replaced.
    pub async fn set_default_currency(
        &mut self,
        currency: &str,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let before = self.default_currency().await?;
        if before == currency {
            return Ok(false);
        }
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
             ON CONFLICT (tenant_id) DO UPDATE \
             SET default_currency = EXCLUDED.default_currency, updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(currency)
        .execute(&mut **self)
        .await?;
        let (old, new) = (
            json!({ "currency": before }),
            json!({ "currency": currency }),
        );
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "setting",
            target_key: "default_currency",
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(true)
    }

    /// The `entorno` sent to the tenant's bot (`prod` when it never chose one).
    pub async fn bot_environment(&mut self) -> Result<String, StoreError> {
        let stored: Option<String> =
            sqlx::query_scalar("SELECT bot_environment FROM tenant_settings")
                .fetch_optional(&mut **self)
                .await?;
        Ok(stored.unwrap_or_else(|| DEFAULT_BOT_ENVIRONMENT.to_string()))
    }

    /// Sets the bot environment (already validated). Same contract as
    /// [`TenantTx::set_default_currency`]: a change writes the row and one audit row, the current
    /// value writes nothing. Returns whether anything changed.
    pub async fn set_bot_environment(
        &mut self,
        environment: &str,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let before = self.bot_environment().await?;
        if before == environment {
            return Ok(false);
        }
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, bot_environment) VALUES ($1, $2) \
             ON CONFLICT (tenant_id) DO UPDATE \
             SET bot_environment = EXCLUDED.bot_environment, updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(environment)
        .execute(&mut **self)
        .await?;
        let (old, new) = (
            json!({ "environment": before }),
            json!({ "environment": environment }),
        );
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "setting",
            target_key: "bot_environment",
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(true)
    }

    /// Serializes the writers of the tenant's settings until the transaction ends.
    pub async fn lock_tenant_settings(&mut self) -> Result<(), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Who the chat assistant acts as and which published assistant was chosen (T28b5).
    pub async fn chat_assistant(&mut self) -> Result<(Option<Uuid>, Option<String>), StoreError> {
        let stored = sqlx::query_as(
            "SELECT assistant_user_id, assistant_bot_id FROM tenant_settings WHERE tenant_id = $1",
        )
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(stored.unwrap_or_default())
    }

    /// Saves it (already validated): a change writes the row and one audit row.
    pub async fn set_chat_assistant(
        &mut self,
        user: Option<Uuid>,
        bot: Option<&str>,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        self.lock_tenant_settings().await?;
        let (old_user, old_bot) = self.chat_assistant().await?;
        if (old_user, old_bot.as_deref()) == (user, bot) {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, assistant_user_id, assistant_bot_id) \
             VALUES ($1, $2, $3) ON CONFLICT (tenant_id) DO UPDATE \
             SET assistant_user_id = EXCLUDED.assistant_user_id, \
                 assistant_bot_id = EXCLUDED.assistant_bot_id, updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(user)
        .bind(bot)
        .execute(&mut **self)
        .await?;
        let (before, after) = (
            json!({ "userId": old_user, "botId": old_bot }),
            json!({ "userId": user, "botId": bot }),
        );
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: "assistant_runtime",
            target_type: "setting",
            target_key: "chat_assistant",
            before: Some(&before),
            after: Some(&after),
        })
        .await?;
        Ok(())
    }

    /// Reads the tenant's company profile and brand logo metadata. Falls back to `tenants.name`
    /// and [`DEFAULT_TIMEZONE`] when the tenant has never saved custom company settings.
    /// The time zone the tenant's days are lived in.
    pub async fn timezone(&mut self) -> Result<String, StoreError> {
        let stored: Option<String> =
            sqlx::query_scalar("SELECT timezone FROM tenant_settings WHERE tenant_id = $1")
                .bind(self.tenant_id)
                .fetch_optional(&mut **self)
                .await?;
        Ok(stored.unwrap_or_else(|| crate::sellium_panel::SALES_TIMEZONE.to_string()))
    }

    pub async fn company_profile(&mut self) -> Result<CompanyProfileRow, StoreError> {
        let row = sqlx::query(
            "SELECT t.slug, t.name AS tenant_name, \
                    s.display_name, s.legal_name, s.tax_id, s.support_email, s.website, s.timezone, \
                    l.sha256 AS logo_sha256, l.width AS logo_width, l.height AS logo_height, \
                    l.content_type AS logo_content_type \
             FROM tenants t \
             LEFT JOIN tenant_settings s ON s.tenant_id = t.id \
             LEFT JOIN tenant_brand_logos l ON l.tenant_id = t.id \
             WHERE t.id = $1",
        )
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?;
        let tenant_name: String = row.try_get("tenant_name")?;
        let stored_display_name: Option<String> = row.try_get("display_name")?;
        let logo_sha256: Option<String> = row.try_get("logo_sha256")?;
        let has_logo = logo_sha256.is_some();
        Ok(CompanyProfileRow {
            display_name: stored_display_name.unwrap_or(tenant_name),
            slug: row.try_get("slug")?,
            legal_name: row.try_get("legal_name")?,
            tax_id: row.try_get("tax_id")?,
            support_email: row.try_get("support_email")?,
            website: row.try_get("website")?,
            timezone: row
                .try_get::<Option<String>, _>("timezone")?
                .unwrap_or_else(|| DEFAULT_TIMEZONE.to_string()),
            has_logo,
            logo_version: logo_sha256.as_deref().map(logo_version_from_hash),
            logo_width: row.try_get("logo_width")?,
            logo_height: row.try_get("logo_height")?,
            logo_content_type: row.try_get("logo_content_type")?,
        })
    }

    /// Updates the tenant's company profile (already validated). Writes nothing if every field
    /// matches the current state; otherwise upserts `tenant_settings` and writes one audit row.
    pub async fn update_company_profile(
        &mut self,
        patch: &CompanyProfilePatch,
        actor: Uuid,
    ) -> Result<(CompanyProfileRow, bool), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let before = self.company_profile().await?;
        if before.display_name == patch.display_name
            && before.legal_name == patch.legal_name
            && before.tax_id == patch.tax_id
            && before.support_email == patch.support_email
            && before.website == patch.website
            && before.timezone == patch.timezone
        {
            return Ok((before, false));
        }
        sqlx::query(
            "INSERT INTO tenant_settings \
                 (tenant_id, display_name, legal_name, tax_id, support_email, website, timezone) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (tenant_id) DO UPDATE SET \
                 display_name = EXCLUDED.display_name, \
                 legal_name = EXCLUDED.legal_name, \
                 tax_id = EXCLUDED.tax_id, \
                 support_email = EXCLUDED.support_email, \
                 website = EXCLUDED.website, \
                 timezone = EXCLUDED.timezone, \
                 updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(&patch.display_name)
        .bind(&patch.legal_name)
        .bind(&patch.tax_id)
        .bind(&patch.support_email)
        .bind(&patch.website)
        .bind(&patch.timezone)
        .execute(&mut **self)
        .await?;
        let after = self.company_profile().await?;
        let old = json!({
            "displayName": before.display_name,
            "legalName": before.legal_name,
            "taxId": before.tax_id,
            "supportEmail": before.support_email,
            "website": before.website,
            "timezone": before.timezone,
        });
        let new = json!({
            "displayName": after.display_name,
            "legalName": after.legal_name,
            "taxId": after.tax_id,
            "supportEmail": after.support_email,
            "website": after.website,
            "timezone": after.timezone,
        });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "setting",
            target_key: "company_profile",
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok((after, true))
    }

    /// Reads the stored brand logo bytes for this tenant, if one has been uploaded.
    pub async fn tenant_brand_logo(&mut self) -> Result<Option<TenantBrandLogoRow>, StoreError> {
        let row = sqlx::query(
            "SELECT content_type, bytes, sha256, width, height FROM tenant_brand_logos",
        )
        .fetch_optional(&mut **self)
        .await?;
        row.map(|r| {
            Ok(TenantBrandLogoRow {
                content_type: r.try_get("content_type")?,
                bytes: r.try_get("bytes")?,
                sha256: r.try_get("sha256")?,
                width: r.try_get("width")?,
                height: r.try_get("height")?,
            })
        })
        .transpose()
    }

    /// Replaces the tenant's brand logo and records metadata (never raw bytes) in the audit trail.
    pub async fn set_tenant_brand_logo(
        &mut self,
        logo: &NewTenantBrandLogo,
        actor: Uuid,
    ) -> Result<CompanyProfileRow, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-brand-logo:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let previous = sqlx::query(
            "SELECT content_type, sha256, width, height, octet_length(bytes)::bigint AS size_bytes \
             FROM tenant_brand_logos",
        )
        .fetch_optional(&mut **self)
        .await?;
        let before = match previous {
            Some(r) => Some(json!({
                "contentType": r.try_get::<String, _>("content_type")?,
                "sha256": r.try_get::<String, _>("sha256")?,
                "width": r.try_get::<i32, _>("width")?,
                "height": r.try_get::<i32, _>("height")?,
                "sizeBytes": r.try_get::<i64, _>("size_bytes")?,
            })),
            None => None,
        };
        sqlx::query(
            "INSERT INTO tenant_brand_logos \
                 (tenant_id, content_type, bytes, sha256, width, height) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (tenant_id) DO UPDATE SET \
                 content_type = EXCLUDED.content_type, \
                 bytes = EXCLUDED.bytes, \
                 sha256 = EXCLUDED.sha256, \
                 width = EXCLUDED.width, \
                 height = EXCLUDED.height, \
                 updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(&logo.content_type)
        .bind(&logo.bytes)
        .bind(&logo.sha256)
        .bind(logo.width)
        .bind(logo.height)
        .execute(&mut **self)
        .await?;
        let after = json!({
            "contentType": logo.content_type,
            "sha256": logo.sha256,
            "width": logo.width,
            "height": logo.height,
            "sizeBytes": logo.bytes.len(),
        });
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: if before.is_some() { "update" } else { "create" },
            section: SECTION,
            target_type: "setting",
            target_key: "brand_logo",
            before: before.as_ref(),
            after: Some(&after),
        })
        .await?;
        self.company_profile().await
    }

    /// Removes the tenant's brand logo if one exists, returning the refreshed company profile.
    pub async fn delete_tenant_brand_logo(
        &mut self,
        actor: Uuid,
    ) -> Result<(CompanyProfileRow, bool), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-brand-logo:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let removed = sqlx::query(
            "DELETE FROM tenant_brand_logos \
             RETURNING content_type, sha256, width, height, octet_length(bytes)::bigint AS size_bytes",
        )
        .fetch_optional(&mut **self)
        .await?;
        let deleted = if let Some(r) = removed {
            let before = json!({
                "contentType": r.try_get::<String, _>("content_type")?,
                "sha256": r.try_get::<String, _>("sha256")?,
                "width": r.try_get::<i32, _>("width")?,
                "height": r.try_get::<i32, _>("height")?,
                "sizeBytes": r.try_get::<i64, _>("size_bytes")?,
            });
            self.insert_setup_audit(&SetupAuditEntry {
                actor,
                action: "delete",
                section: SECTION,
                target_type: "setting",
                target_key: "brand_logo",
                before: Some(&before),
                after: None,
            })
            .await?;
            true
        } else {
            false
        };
        let profile = self.company_profile().await?;
        Ok((profile, deleted))
    }
}
