//! VantiOS threads, messages and run events (migration 0046). Every query runs on a [`TenantTx`].
//! Rows are never hard-deleted: a thread disappears by `deleted_at`, and reads skip it.

use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Oficio {
    pub rubro: String,
    pub glosario: String,
    pub reglas: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiThread {
    pub id: Uuid,
    pub user_id: Uuid,
    pub title: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiMessage {
    pub id: Uuid,
    pub role: String,
    pub content: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AiRunEvent {
    pub seq: i32,
    pub event: String,
    pub payload: Value,
}

impl TenantTx {
    pub async fn oficio(&mut self) -> Result<Oficio, StoreError> {
        let row: Option<(String, String, String)> = sqlx::query_as(
            "SELECT oficio_rubro, oficio_glosario, oficio_reglas FROM tenant_settings",
        )
        .fetch_optional(&mut **self)
        .await?;
        Ok(row
            .map(|(rubro, glosario, reglas)| Oficio {
                rubro,
                glosario,
                reglas,
            })
            .unwrap_or_default())
    }

    pub async fn insert_ai_thread(&mut self, user_id: Uuid) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query("INSERT INTO ai_threads (id, tenant_id, user_id) VALUES ($1, $2, $3)")
            .bind(id)
            .bind(self.tenant_id)
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(id)
    }

    /// The caller's live thread. Another tenant's id and another user's thread are both `None`.
    pub async fn find_ai_thread(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<AiThread>, StoreError> {
        let row: Option<(Uuid, Uuid, Option<String>, DateTime<Utc>)> = sqlx::query_as(
            "SELECT id, user_id, title, created_at FROM ai_threads \
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(|(id, user_id, title, created_at)| AiThread {
            id,
            user_id,
            title,
            created_at,
        }))
    }

    pub async fn touch_ai_thread(&mut self, id: Uuid, title: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE ai_threads SET title = COALESCE(title, $2), updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(title)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn insert_ai_message(
        &mut self,
        thread_id: Uuid,
        role: &str,
        content: &str,
        tool_trace: &Value,
    ) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, tool_trace) \
             VALUES ($1, $2, $3, $4, $5, $6::text::jsonb)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(role)
        .bind(content)
        .bind(tool_trace.to_string())
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    pub async fn list_ai_messages(
        &mut self,
        thread_id: Uuid,
    ) -> Result<Vec<AiMessage>, StoreError> {
        let rows: Vec<(Uuid, String, String, DateTime<Utc>)> = sqlx::query_as(
            "SELECT m.id, m.role, m.content, m.created_at \
             FROM ai_messages m \
             JOIN ai_threads t ON t.id = m.thread_id AND t.tenant_id = m.tenant_id \
             WHERE m.thread_id = $1 AND t.deleted_at IS NULL \
             ORDER BY m.created_at, m.id",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, role, content, created_at)| AiMessage {
                id,
                role,
                content,
                created_at,
            })
            .collect())
    }

    pub async fn insert_ai_run_event(
        &mut self,
        thread_id: Uuid,
        run_id: Uuid,
        seq: i32,
        event: &str,
        payload: &Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(run_id)
        .bind(seq)
        .bind(event)
        .bind(payload.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Events of a run with `seq` greater than `after`. Reading them does not write.
    pub async fn ai_run_events_after(
        &mut self,
        thread_id: Uuid,
        run_id: Uuid,
        after: i32,
    ) -> Result<Vec<AiRunEvent>, StoreError> {
        let rows: Vec<(i32, String, String)> = sqlx::query_as(
            "SELECT e.seq, e.event, e.payload::text \
             FROM ai_run_events e \
             JOIN ai_threads t ON t.id = e.thread_id AND t.tenant_id = e.tenant_id \
             WHERE e.thread_id = $1 AND e.run_id = $2 AND e.seq > $3 AND t.deleted_at IS NULL \
             ORDER BY e.seq",
        )
        .bind(thread_id)
        .bind(run_id)
        .bind(after)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(seq, event, payload)| AiRunEvent {
                seq,
                event,
                payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
            })
            .collect())
    }
}

/// The block that goes in the cached system prompt. Empty parts are omitted.
pub fn oficio_prompt(oficio: &Oficio) -> String {
    let mut parts = Vec::new();
    let rubro = oficio.rubro.trim();
    let glosario = oficio.glosario.trim();
    let reglas = oficio.reglas.trim();
    if !rubro.is_empty() {
        parts.push(format!("Rubro: {rubro}"));
    }
    if !glosario.is_empty() {
        parts.push(format!("Glosario: {glosario}"));
    }
    if !reglas.is_empty() {
        parts.push(format!("Reglas: {reglas}"));
    }
    parts.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oficio_prompt_keeps_only_the_filled_parts() {
        let text = oficio_prompt(&Oficio {
            rubro: " frigorífico ".into(),
            glosario: String::new(),
            reglas: "corte es un corte de carne".into(),
        });
        assert_eq!(
            text,
            "Rubro: frigorífico\nReglas: corte es un corte de carne"
        );
        assert!(oficio_prompt(&Oficio::default()).is_empty());
    }
}
