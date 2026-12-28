//! Web chat channels (S32, migration 0114): the line a public key names and the hosts it may
//! appear on.

use serde_json::json;
use uuid::Uuid;

use crate::channel_integrations::{ChannelLine, LINE_COLUMNS, PROVIDER_WEB, SECTION};
use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

impl TenantTx {
    /// The connected web chat line of this company that `key` names.
    pub async fn web_chat_line(&mut self, key: &str) -> Result<Option<ChannelLine>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {LINE_COLUMNS} FROM channel_lines \
             WHERE tenant_id = $1 AND provider = $2 AND external_line_id = $3 AND is_active"
        ))
        .bind(self.tenant_id)
        .bind(PROVIDER_WEB)
        .bind(key)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn channel_sites(&mut self, line_id: Uuid) -> Result<Vec<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT host FROM channel_line_sites WHERE tenant_id = $1 AND line_id = $2 \
             ORDER BY host COLLATE \"C\"",
        )
        .bind(self.tenant_id)
        .bind(line_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Replaces the hosts of a line with `hosts` (already validated, sorted and without
    /// repeats) and audits it; the same list writes nothing. Call it after
    /// [`Self::lock_channel_integrations`].
    pub async fn replace_channel_sites(
        &mut self,
        line_id: Uuid,
        hosts: &[String],
        actor: Uuid,
    ) -> Result<(), StoreError> {
        let before = self.channel_sites(line_id).await?;
        if before == hosts {
            return Ok(());
        }
        sqlx::query("DELETE FROM channel_line_sites WHERE tenant_id = $1 AND line_id = $2")
            .bind(self.tenant_id)
            .bind(line_id)
            .execute(&mut **self)
            .await?;
        sqlx::query(
            "INSERT INTO channel_line_sites (tenant_id, line_id, host) \
             SELECT $1, $2, unnest($3::text[])",
        )
        .bind(self.tenant_id)
        .bind(line_id)
        .bind(hosts)
        .execute(&mut **self)
        .await?;
        let (before, after) = (json!({ "sites": before }), json!({ "sites": hosts }));
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "channel_line",
            target_key: &line_id.to_string(),
            before: Some(&before),
            after: Some(&after),
        })
        .await
    }
}
