//! What happened on each channel line (S31). A customer message counts for the line recorded on it
//! (migration 0113), else for the line of its chat. There is one chat per customer (S28), so a
//! reply answers the chat on every line, whichever number it left from. Every statement is scoped to the tenant by `$1` and by RLS.

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::{StoreError, TenantTx};

/// Holds for the reply `m` unless its delivery did not get there, as in `chat_month`.
macro_rules! arrived {
    () => {
        "NOT EXISTS (SELECT 1 FROM chat_outbound_messages f \
                     WHERE f.tenant_id = $1 AND f.message_id = m.id AND f.status IN ('dead', 'failed'))"
    };
}

macro_rules! documented {
    () => {
        "(NOT $4 OR EXISTS (SELECT 1 FROM arconte_documents d \
          WHERE d.tenant_id = $1 AND d.conversation_id = c.id AND d.deleted_at IS NULL))"
    };
}

/// Per line, the chats of `[$2, $3)` and who answered them. Public SQL, as in `chat_month`, so a
/// test can EXPLAIN exactly what runs.
pub const CHANNEL_MONTH_SQL: &str = concat!(
    "\
WITH asked AS ( \
  SELECT COALESCE(m.channel_line_id, c.channel_line_id) AS line_id, m.conversation_id, \
         min(m.sent_date) AS asked \
  FROM console_messages m \
  JOIN console_conversations c \
    ON c.tenant_id = $1 AND c.id = m.conversation_id AND c.deleted_at IS NULL \
  WHERE m.tenant_id = $1 AND m.is_inbound AND m.deleted_at IS NULL \
    AND m.sent_date >= $2 AND m.sent_date < $3 \
  GROUP BY 1, 2 \
), x AS ( \
  SELECT a.line_id, r.person, r.assistant \
  FROM asked a \
  JOIN console_conversations c ON c.tenant_id = $1 AND c.id = a.conversation_id \
  LEFT JOIN LATERAL ( \
    SELECT bool_or(m.source = 'human') AS person, \
           bool_or(m.source IN ('bot', 'arconte')) AS assistant \
    FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = a.conversation_id AND NOT m.is_inbound \
      AND m.deleted_at IS NULL AND m.source IN ('bot', 'human', 'arconte') \
      AND m.sent_date >= a.asked AND ",
    arrived!(),
    " \
  ) r ON true \
  WHERE a.line_id IS NOT NULL \
) \
SELECT line_id, count(*) AS conversations, \
       count(*) FILTER (WHERE person) AS by_person, \
       count(*) FILTER (WHERE assistant AND person IS NOT TRUE) AS by_assistant \
FROM x GROUP BY line_id"
);

/// The newest customer message of each line. A message without a line of its own can only be newer
/// than the newest recorded one in a chat that moved since then, so only those chats are read.
pub const CHANNEL_LAST_SQL: &str = "\
SELECT l.id AS line_id, GREATEST(r.at, u.at) AS at \
FROM channel_lines l \
LEFT JOIN LATERAL ( \
  SELECT m.sent_date AS at FROM console_messages m \
  JOIN console_conversations c \
    ON c.tenant_id = $1 AND c.id = m.conversation_id AND c.deleted_at IS NULL \
  WHERE m.tenant_id = $1 AND m.channel_line_id = l.id AND m.is_inbound AND m.deleted_at IS NULL \
  ORDER BY m.sent_date DESC, m.id DESC LIMIT 1 \
) r ON true \
LEFT JOIN LATERAL ( \
  SELECT max(n.at) AS at FROM console_conversations c \
  CROSS JOIN LATERAL ( \
    SELECT m.sent_date AS at FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = c.id AND m.is_inbound \
      AND m.deleted_at IS NULL AND m.channel_line_id IS NULL \
    ORDER BY m.sent_date DESC, m.id DESC LIMIT 1 \
  ) n \
  WHERE c.tenant_id = $1 AND c.channel_line_id = l.id AND c.deleted_at IS NULL \
    AND c.last_message_date >= COALESCE(r.at, '-infinity') \
) u ON true \
WHERE l.tenant_id = $1";

/// The `$3` newest customer messages of the line `$2`, found as in [`CHANNEL_LAST_SQL`]; with
/// `$4`, only those of chats that carry a document.
pub const CHANNEL_MESSAGES_SQL: &str = concat!(
    "\
WITH recorded AS ( \
  SELECT m.id, m.conversation_id, m.text, m.sent_date FROM console_messages m \
  JOIN console_conversations c \
    ON c.tenant_id = $1 AND c.id = m.conversation_id AND c.deleted_at IS NULL \
  WHERE m.tenant_id = $1 AND m.channel_line_id = $2 AND m.is_inbound AND m.deleted_at IS NULL \
    AND ",
    documented!(),
    " \
  ORDER BY m.sent_date DESC, m.id DESC LIMIT $3 \
), oldest AS ( \
  SELECT CASE WHEN count(*) = $3 THEN min(sent_date) ELSE '-infinity' END AS at FROM recorded \
), unrecorded AS ( \
  SELECT n.id, n.conversation_id, n.text, n.sent_date FROM oldest \
  JOIN console_conversations c \
    ON c.tenant_id = $1 AND c.channel_line_id = $2 AND c.deleted_at IS NULL \
   AND c.last_message_date >= oldest.at \
   AND ",
    documented!(),
    " \
  CROSS JOIN LATERAL ( \
    SELECT m.id, m.conversation_id, m.text, m.sent_date FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = c.id AND m.is_inbound \
      AND m.deleted_at IS NULL AND m.channel_line_id IS NULL \
    ORDER BY m.sent_date DESC, m.id DESC LIMIT $3 \
  ) n \
  ORDER BY n.sent_date DESC, n.id DESC LIMIT $3 \
), newest AS ( \
  SELECT * FROM recorded UNION ALL SELECT * FROM unrecorded \
  ORDER BY sent_date DESC, id DESC LIMIT $3 \
) \
SELECT n.id, n.conversation_id, COALESCE(c.display_name, c.session_key) AS sender, \
       left(n.text, 200) AS text, n.sent_date, r.source AS answer_source \
FROM newest n \
JOIN console_conversations c ON c.tenant_id = $1 AND c.id = n.conversation_id \
LEFT JOIN LATERAL ( \
  SELECT m.source FROM console_messages m \
  WHERE m.tenant_id = $1 AND m.conversation_id = n.conversation_id AND NOT m.is_inbound \
    AND m.deleted_at IS NULL AND m.source IN ('bot', 'human', 'arconte') \
    AND m.sent_date >= n.sent_date AND ",
    arrived!(),
    " \
  ORDER BY m.sent_date, m.id LIMIT 1 \
) r ON true \
ORDER BY n.sent_date DESC, n.id DESC"
);

#[derive(Debug, Clone, Copy, sqlx::FromRow)]
pub struct LineMonthRow {
    pub line_id: Uuid,
    pub conversations: i64,
    pub by_person: i64,
    pub by_assistant: i64,
}

#[derive(Debug, Clone, Copy, sqlx::FromRow)]
pub struct LineLastRow {
    pub line_id: Uuid,
    pub at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LineMessageRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub sender: String,
    pub text: String,
    pub sent_date: DateTime<Utc>,
    /// `source` of the first answer from the line, `None` while there is none.
    pub answer_source: Option<String>,
}

impl TenantTx {
    /// Lines without a chat in `[from, to)` have no row.
    pub async fn channel_line_month(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<LineMonthRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(CHANNEL_MONTH_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .fetch_all(&mut **self)
            .await?)
    }

    pub async fn channel_line_last_messages(&mut self) -> Result<Vec<LineLastRow>, StoreError> {
        Ok(sqlx::query_as(CHANNEL_LAST_SQL)
            .bind(self.tenant_id)
            .fetch_all(&mut **self)
            .await?)
    }

    pub async fn channel_line_messages(
        &mut self,
        line_id: Uuid,
        limit: i64,
        documented_only: bool,
    ) -> Result<Vec<LineMessageRow>, StoreError> {
        Ok(sqlx::query_as(CHANNEL_MESSAGES_SQL)
            .bind(self.tenant_id)
            .bind(line_id)
            .bind(limit)
            .bind(documented_only)
            .fetch_all(&mut **self)
            .await?)
    }
}
