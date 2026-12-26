//! What reaches the tools only Vantegrate's people hand out ([`PLATFORM_TOOLS`]): the sets that
//! carry one, the groups that carry it and the people in them, muted or not (muting can be taken away later
//! by somebody who does not see who is waiting), and the people who hold it now. The API
//! compares it before and after a write of permissions: it may only grow by the hand of a person
//! who already holds the tool.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::grants::PLATFORM_TOOLS;

use crate::{StoreError, TenantTx};

/// `(kind, id, tool)` with the date it ends (`None` = never).
#[derive(Debug, Default)]
pub struct PlatformReach(HashMap<(String, Uuid, String), Option<DateTime<Utc>>>);

impl PlatformReach {
    /// Whether `after` gives a tool that `actor` did not hold before the write: to a set, a group
    /// or a person that did not have it, or for longer.
    pub fn grew_beyond(&self, after: &PlatformReach, actor: Uuid) -> bool {
        after.0.iter().any(|(entry, until)| {
            let (_, _, tool) = entry;
            let grew = match (self.0.get(entry), until) {
                (None, _) | (Some(Some(_)), None) => true,
                (Some(None), _) => false,
                (Some(Some(before)), Some(after)) => after > before,
            };
            let holder = ("active_holder".to_string(), actor, tool.clone());
            grew && !self.0.contains_key(&holder)
        })
    }
}

impl TenantTx {
    /// Lapsed assignments do not count. An inactive person counts apart from an active one, so
    /// reactivating them is growth.
    pub async fn platform_reach(&mut self) -> Result<PlatformReach, StoreError> {
        let rows: Vec<(String, Uuid, String, Option<DateTime<Utc>>)> = sqlx::query_as(
            "WITH carrier AS ( \
                 SELECT permission_set_id, resource_key AS tool FROM permission_set_grants \
                 WHERE tenant_id = $1 AND resource_type = 'tool' AND resource_key = ANY($2) \
                   AND actions_mask <> 0 \
             ), carrying AS ( \
                 SELECT DISTINCT c.permission_set_group_id, k.tool, EXISTS ( \
                     SELECT 1 FROM muting_permission_sets m \
                     JOIN muting_permission_set_grants g ON g.muting_permission_set_id = m.id \
                     WHERE m.permission_set_group_id = c.permission_set_group_id \
                       AND g.resource_type = 'tool' AND g.resource_key = k.tool \
                       AND g.actions_mask <> 0) AS muted \
                 FROM permission_set_group_components c JOIN carrier k USING (permission_set_id) \
                 WHERE c.tenant_id = $1 \
             ), assigned AS ( \
                 SELECT a.user_id, k.tool, a.expiration_date, false AS muted \
                 FROM user_permission_sets a JOIN carrier k USING (permission_set_id) \
                 WHERE a.tenant_id = $1 \
                 UNION ALL \
                 SELECT a.user_id, c.tool, a.expiration_date, c.muted \
                 FROM user_permission_set_groups a JOIN carrying c USING (permission_set_group_id) \
                 WHERE a.tenant_id = $1 \
             ), live AS ( \
                 SELECT * FROM assigned WHERE expiration_date IS NULL OR expiration_date > now() \
             ), assignee AS ( \
                 SELECT user_id, tool, CASE WHEN bool_or(expiration_date IS NULL) THEN NULL \
                                            ELSE max(expiration_date) END AS until \
                 FROM live GROUP BY user_id, tool \
             ), holder AS ( \
                 SELECT user_id, tool, CASE WHEN bool_or(expiration_date IS NULL) THEN NULL \
                                            ELSE max(expiration_date) END AS until \
                 FROM live WHERE NOT muted GROUP BY user_id, tool \
             ) \
             SELECT 'set', permission_set_id, tool, NULL::timestamptz FROM carrier \
             UNION ALL SELECT 'group', permission_set_group_id, tool, NULL FROM carrying \
             UNION ALL SELECT 'unmuted_group', permission_set_group_id, tool, NULL \
                 FROM carrying WHERE NOT muted \
             UNION ALL SELECT 'assignee', user_id, tool, until FROM assignee \
             UNION ALL SELECT 'holder', user_id, tool, until FROM holder \
             UNION ALL SELECT 'active_holder', h.user_id, h.tool, h.until \
                 FROM holder h JOIN users u ON u.id = h.user_id AND u.tenant_id = $1 AND u.is_active",
        )
        .bind(self.tenant_id)
        .bind(&PLATFORM_TOOLS[..])
        .fetch_all(&mut **self)
        .await?;
        Ok(PlatformReach(
            rows.into_iter()
                .map(|(kind, id, tool, until)| ((kind, id, tool), until))
                .collect(),
        ))
    }
}
