//! The chat figures of one month for the Setup summaries (T15). Every statement takes the month as
//! `[$2, $3)` instants and is scoped to the tenant by `$1` and by RLS. Public SQL so a test can
//! EXPLAIN exactly what runs.

use chrono::{DateTime, Utc};

use crate::sellium_panel::SALES_TIMEZONE;
use crate::{StoreError, TenantTx};

/// Holds for the message `m` unless its delivery did not get there: given up (`dead`), or refused
/// or waiting for a retry (`failed`). A message with no delivery (web chat) holds.
macro_rules! arrived {
    () => {
        "NOT EXISTS (SELECT 1 FROM chat_outbound_messages o \
                     WHERE o.tenant_id = $1 AND o.message_id = m.id AND o.status IN ('dead', 'failed'))"
    };
}

/// Conversations (not deleted) in which the customer wrote in the month: one row per Buenos Aires
/// day (`day` set), one per channel (`channel` set) and one for the whole month (both null), each
/// counting a conversation once. `$4` is the timezone.
pub const CHAT_ACTIVITY_SQL: &str = "\
WITH d AS ( \
  SELECT DISTINCT conversation_id, (sent_date AT TIME ZONE $4)::date AS day \
  FROM console_messages \
  WHERE tenant_id = $1 AND is_inbound AND deleted_at IS NULL AND sent_date >= $2 AND sent_date < $3 \
), j AS ( \
  SELECT d.conversation_id, d.day, c.channel \
  FROM d JOIN console_conversations c ON c.tenant_id = $1 AND c.id = d.conversation_id \
  WHERE c.deleted_at IS NULL \
) \
SELECT to_char(day, 'YYYY-MM-DD') AS day, channel, count(DISTINCT conversation_id) AS conversations \
FROM j GROUP BY GROUPING SETS ((day), (channel), ()) ORDER BY day, conversations DESC, channel";

/// Conversations whose first customer message is in the month: how many were answered (by the
/// assistant, Arconte's automatic reply or a person), how many were not, and the median of the
/// seconds from that message to the first answer. A message that did not arrive is not an answer,
/// and mail is left out: the console only receives it.
pub const CHAT_FIRST_RESPONSE_SQL: &str = concat!(
    "\
WITH active AS ( \
  SELECT DISTINCT conversation_id FROM console_messages \
  WHERE tenant_id = $1 AND is_inbound AND deleted_at IS NULL AND sent_date >= $2 AND sent_date < $3 \
), started AS ( \
  SELECT c.id, f.sent_date AS asked \
  FROM active a \
  JOIN console_conversations c \
    ON c.tenant_id = $1 AND c.id = a.conversation_id AND c.deleted_at IS NULL \
   AND c.channel <> 'Email' \
  CROSS JOIN LATERAL ( \
    SELECT m.sent_date FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = c.id AND m.is_inbound AND m.deleted_at IS NULL \
    ORDER BY m.sent_date, m.id LIMIT 1) f \
  WHERE f.sent_date >= $2 \
), x AS ( \
  SELECT extract(epoch FROM r.sent_date - s.asked)::float8 AS secs \
  FROM started s \
  LEFT JOIN LATERAL ( \
    SELECT m.sent_date FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = s.id AND NOT m.is_inbound \
      AND m.deleted_at IS NULL AND m.source IN ('bot', 'human', 'arconte') AND m.sent_date >= s.asked \
      AND ",
    arrived!(),
    " \
    ORDER BY m.sent_date, m.id LIMIT 1) r ON true \
) \
SELECT count(secs) AS answered, count(*) - count(secs) AS unanswered, \
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs))::bigint AS median_seconds \
FROM x"
);

/// Conversations closed in the month and still closed in which the customer wrote during the stretch
/// that close ends: from the previous close (the last one before the last reopening), or from the
/// start. One closed again without a new message is left out of every number. `without_person`: the
/// assistant answered in that stretch and no person did, counting only what arrived. Mail is left
/// out, as above.
pub const CHAT_CLOSING_SQL: &str = concat!(
    "\
WITH closed AS ( \
  SELECT id, closed_at FROM console_conversations \
  WHERE tenant_id = $1 AND is_closed AND deleted_at IS NULL AND closed_at >= $2 AND closed_at < $3 \
    AND channel <> 'Email' \
), x AS ( \
  SELECT c.closed_at, q.asked, r.human, r.assistant \
  FROM closed c \
  LEFT JOIN LATERAL ( \
    SELECT e.created_at AS at FROM console_events e \
    WHERE e.tenant_id = $1 AND e.conversation_id = c.id AND e.event_type = 'Closed' \
      AND e.created_at < ( \
        SELECT max(o.created_at) FROM console_events o \
        WHERE o.tenant_id = $1 AND o.conversation_id = c.id AND o.event_type = 'Reopened') \
    ORDER BY e.created_at DESC LIMIT 1) prev ON true \
  LEFT JOIN LATERAL ( \
    SELECT m.sent_date AS asked FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = c.id AND m.is_inbound AND m.deleted_at IS NULL \
      AND m.sent_date > COALESCE(prev.at, '-infinity') AND m.sent_date <= c.closed_at \
    ORDER BY m.sent_date, m.id LIMIT 1) q ON true \
  LEFT JOIN LATERAL ( \
    SELECT bool_or(m.source = 'human' AND ",
    arrived!(),
    ") AS human, \
           bool_or(m.source IN ('bot', 'arconte') AND ",
    arrived!(),
    ") AS assistant \
    FROM console_messages m \
    WHERE m.tenant_id = $1 AND m.conversation_id = c.id AND NOT m.is_inbound \
      AND m.deleted_at IS NULL AND m.sent_date >= q.asked AND m.sent_date <= c.closed_at) r ON true \
) \
SELECT count(asked) AS timed, \
       round(percentile_cont(0.5) WITHIN GROUP \
             (ORDER BY extract(epoch FROM closed_at - asked)::float8))::bigint AS median_seconds, \
       count(*) FILTER (WHERE assistant AND human IS NOT TRUE) AS without_person \
FROM x"
);

/// A row of [`CHAT_ACTIVITY_SQL`].
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ChatActivityRow {
    pub day: Option<String>,
    pub channel: Option<String>,
    pub conversations: i64,
}

#[derive(Debug, Clone, Copy, sqlx::FromRow)]
pub struct ChatFirstResponseRow {
    pub answered: i64,
    pub unanswered: i64,
    pub median_seconds: Option<i64>,
}

#[derive(Debug, Clone, Copy, sqlx::FromRow)]
pub struct ChatClosingRow {
    pub timed: i64,
    pub median_seconds: Option<i64>,
    pub without_person: i64,
}

impl TenantTx {
    pub async fn chat_month_activity(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<ChatActivityRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(CHAT_ACTIVITY_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .bind(SALES_TIMEZONE)
            .fetch_all(&mut **self)
            .await?)
    }

    pub async fn chat_month_first_response(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<ChatFirstResponseRow, StoreError> {
        Ok(sqlx::query_as(CHAT_FIRST_RESPONSE_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .fetch_one(&mut **self)
            .await?)
    }

    pub async fn chat_month_closing(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<ChatClosingRow, StoreError> {
        Ok(sqlx::query_as(CHAT_CLOSING_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .fetch_one(&mut **self)
            .await?)
    }
}
