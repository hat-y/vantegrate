//! Chat console storage (T60, migration 0026, ADR-0001 D52): folders, auto-filing rules,
//! conversations, messages and the append-only event trail, all inside the tenant transaction.
//! Who may call what (capabilities, the 24 h intervention window, licence) belongs to the HTTP
//! layer (T61+); these functions only keep the rows consistent.

use chrono::{DateTime, Utc};
use sqlx::postgres::PgArguments;
use sqlx::query::QueryAs;
use sqlx::{FromRow, Postgres};
use uuid::Uuid;

use crate::chat_assign::unread_sql;
use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatChannel {
    Whatsapp,
    Instagram,
    TikTok,
    Web,
    /// Receive-only (migration 0079): mail that brought an Arconte document. Never delivered.
    Email,
}

impl ChatChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatChannel::Whatsapp => "Whatsapp",
            ChatChannel::Instagram => "Instagram",
            ChatChannel::TikTok => "TikTok",
            ChatChannel::Web => "Web",
            ChatChannel::Email => "Email",
        }
    }

    /// Whether nothing can be sent through the channel: its conversations cannot be answered.
    pub fn is_receive_only(self) -> bool {
        matches!(self, ChatChannel::Email)
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::Whatsapp,
            Self::Instagram,
            Self::TikTok,
            Self::Web,
            Self::Email,
        ]
        .into_iter()
        .find(|c| c.as_str() == value)
    }
}

/// Who produced a message (hub model, D52).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageSource {
    /// The contact, through the channel.
    Channel,
    Bot,
    Human,
    System,
    /// Arconte's automatic reply about a document (migration 0040).
    Arconte,
}

impl MessageSource {
    pub fn as_str(self) -> &'static str {
        match self {
            MessageSource::Channel => "channel",
            MessageSource::Bot => "bot",
            MessageSource::Human => "human",
            MessageSource::System => "system",
            MessageSource::Arconte => "arconte",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventSource {
    Agent,
    ManyChat,
    Web,
}

impl EventSource {
    pub fn as_str(self) -> &'static str {
        match self {
            EventSource::Agent => "Agent",
            EventSource::ManyChat => "ManyChat",
            EventSource::Web => "Web",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatFolder {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    pub sort_order: i32,
    pub archived_at: Option<DateTime<Utc>>,
    /// Conversations (not deleted) filed in the folder; 0 outside [`TenantTx::list_chat_folders`].
    pub conversation_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatFolderRule {
    pub id: Uuid,
    pub folder_id: Uuid,
    pub name: String,
    pub match_channel: Option<String>,
    pub match_needs_human: Option<bool>,
    pub match_is_hitl: Option<bool>,
    pub match_is_closed: Option<bool>,
    pub enabled: bool,
    pub priority: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatConversation {
    pub id: Uuid,
    pub channel: String,
    pub session_key: String,
    pub subscriber_id: Option<String>,
    pub display_name: Option<String>,
    pub is_human_in_the_loop: bool,
    pub needs_human_intervention: bool,
    pub had_human_intervention: bool,
    pub had_error: bool,
    pub is_closed: bool,
    pub closed_at: Option<DateTime<Utc>>,
    pub follow_up_sent: bool,
    pub last_message_date: DateTime<Utc>,
    pub last_message_preview: Option<String>,
    pub folder_id: Option<Uuid>,
    /// Operator in charge (S37); `None` when unassigned or the user was deleted.
    pub assigned_user_id: Option<Uuid>,
    pub assignment_group_key: Option<String>,
    pub assigned_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// Integration line the conversation came through (`None` for web chat).
    pub channel_line_id: Option<Uuid>,
    pub segment: Option<String>,
    /// Why the bot asked for a person; cleared when the request is dismissed.
    pub escalation_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatMessage {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub text: String,
    pub is_inbound: bool,
    pub is_agent_message: bool,
    pub is_human_message: bool,
    pub display_name: Option<String>,
    pub sent_date: DateTime<Utc>,
    pub external_id: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatEvent {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub related_message_id: Option<Uuid>,
    pub event_type: String,
    pub event_detail: Option<String>,
    pub performed_by: Option<Uuid>,
    pub performed_by_name: Option<String>,
    pub rating: Option<i16>,
    pub previous_value: Option<String>,
    pub new_value: Option<String>,
    pub source_system: String,
    pub external_id: String,
    pub created_at: DateTime<Utc>,
}

/// Who did something in the console (an operator) or `None` for the agent/provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    pub user_id: Option<Uuid>,
    pub name: String,
}

const FOLDER_COLS: &str =
    "id, key, label, sort_order, archived_at, 0::bigint AS conversation_count";
const RULE_COLS: &str = "id, folder_id, name, match_channel, match_needs_human, match_is_hitl, \
    match_is_closed, enabled, priority";
pub(crate) const CONV_COLS: &str = "id, channel, session_key, subscriber_id, display_name, \
    is_human_in_the_loop, needs_human_intervention, had_human_intervention, had_error, is_closed, \
    closed_at, follow_up_sent, last_message_date, last_message_preview, folder_id, assigned_user_id, \
    assignment_group_key, assigned_at, created_at, channel_line_id, segment, escalation_reason";
pub(crate) const MESSAGE_COLS: &str = "id, conversation_id, text, is_inbound, is_agent_message, \
    is_human_message, display_name, sent_date, external_id, source";
const EVENT_COLS: &str = "id, conversation_id, related_message_id, event_type, event_detail, \
    performed_by, performed_by_name, rating, previous_value, new_value, source_system, \
    external_id, created_at";

/// The inbox preview is the first 255 characters of the contact's last message (TS slice(0, 255)).
pub const PREVIEW_CHARS: i32 = 255;

/// Change of a folder: absent fields stay. `archived` true stamps `archived_at`, false clears it.
#[derive(Debug, Clone, Default)]
pub struct FolderPatch {
    pub label: Option<String>,
    pub sort_order: Option<i32>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct NewRule {
    pub folder_id: Uuid,
    pub name: String,
    pub match_channel: Option<ChatChannel>,
    pub match_needs_human: Option<bool>,
    pub match_is_hitl: Option<bool>,
    pub match_is_closed: Option<bool>,
    pub enabled: bool,
    pub priority: i32,
}

/// Change of a rule: `None` leaves the column, `Some(None)` clears a nullable matcher.
#[derive(Debug, Clone, Default)]
pub struct RulePatch {
    pub folder_id: Option<Uuid>,
    pub name: Option<String>,
    pub match_channel: Option<Option<ChatChannel>>,
    pub match_needs_human: Option<Option<bool>>,
    pub match_is_hitl: Option<Option<bool>>,
    pub match_is_closed: Option<Option<bool>>,
    pub enabled: Option<bool>,
    pub priority: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleOutcome {
    Saved(ChatFolderRule),
    RuleNotFound,
    /// The target folder does not exist (in this tenant) or is archived (TS "Unknown or archived
    /// folder").
    FolderUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveOutcome {
    Moved,
    ConversationNotFound,
    FolderUnavailable,
}

impl TenantTx {
    /// Folders ordered by (sort_order, id) with their live conversation count. Archived ones only
    /// when asked (TS `listFolders`).
    pub async fn list_chat_folders(
        &mut self,
        include_archived: bool,
    ) -> Result<Vec<ChatFolder>, StoreError> {
        self.list_chat_folders_in(include_archived, false).await
    }

    /// [`Self::list_chat_folders`]; with `arconte_only` each count only has the conversations
    /// that carry a live Arconte document.
    pub async fn list_chat_folders_in(
        &mut self,
        include_archived: bool,
        arconte_only: bool,
    ) -> Result<Vec<ChatFolder>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT f.id, f.key, f.label, f.sort_order, f.archived_at, \
                    count(c.id) AS conversation_count \
             FROM chat_folders f \
             LEFT JOIN console_conversations c \
                    ON c.folder_id = f.id AND c.tenant_id = f.tenant_id AND c.deleted_at IS NULL \
                   AND (NOT $2 OR EXISTS (SELECT 1 FROM arconte_documents d \
                        WHERE d.conversation_id = c.id AND d.deleted_at IS NULL)) \
             WHERE ($1 OR f.archived_at IS NULL) \
             GROUP BY f.id ORDER BY f.sort_order, f.id",
        )
        .bind(include_archived)
        .bind(arconte_only)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn find_chat_folder(&mut self, id: Uuid) -> Result<Option<ChatFolder>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {FOLDER_COLS} FROM chat_folders WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Highest `sort_order` of the tenant (0 without folders), to append a new folder last.
    pub async fn max_chat_folder_sort_order(&mut self) -> Result<i32, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT COALESCE(max(sort_order), 0) FROM chat_folders")
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// Creates a folder; `None` when the key is already taken in this tenant (TS
    /// DUPLICATE_FOLDER_KEY), decided by the unique constraint, not a read-then-write.
    pub async fn create_chat_folder(
        &mut self,
        key: &str,
        label: &str,
        sort_order: i32,
    ) -> Result<Option<ChatFolder>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO chat_folders (id, tenant_id, key, label, sort_order) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, key) DO NOTHING \
             RETURNING {FOLDER_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(key)
        .bind(label)
        .bind(sort_order)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn update_chat_folder(
        &mut self,
        id: Uuid,
        patch: &FolderPatch,
    ) -> Result<Option<ChatFolder>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE chat_folders SET \
                label = COALESCE($2, label), \
                sort_order = COALESCE($3, sort_order), \
                archived_at = CASE WHEN $4::bool IS NULL THEN archived_at \
                                   WHEN $4 THEN COALESCE(archived_at, clock_timestamp()) \
                                   ELSE NULL END, \
                updated_at = clock_timestamp() \
             WHERE id = $1 RETURNING {FOLDER_COLS}"
        ))
        .bind(id)
        .bind(&patch.label)
        .bind(patch.sort_order)
        .bind(patch.archived)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// All rules, highest priority first (TS `listFolderRules`).
    pub async fn list_chat_folder_rules(&mut self) -> Result<Vec<ChatFolderRule>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RULE_COLS} FROM chat_folder_rules ORDER BY priority DESC, id DESC"
        ))
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn create_chat_folder_rule(
        &mut self,
        rule: &NewRule,
    ) -> Result<RuleOutcome, StoreError> {
        let row: Option<ChatFolderRule> = sqlx::query_as(&format!(
            "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name, match_channel, \
                match_needs_human, match_is_hitl, match_is_closed, enabled, priority) \
             SELECT $1::uuid, $2::uuid, f.id, $4::text, $5::text, $6::bool, $7::bool, $8::bool, \
                    $9::bool, $10::int FROM chat_folders f \
             WHERE f.id = $3 AND f.archived_at IS NULL RETURNING {RULE_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(rule.folder_id)
        .bind(&rule.name)
        .bind(rule.match_channel.map(ChatChannel::as_str))
        .bind(rule.match_needs_human)
        .bind(rule.match_is_hitl)
        .bind(rule.match_is_closed)
        .bind(rule.enabled)
        .bind(rule.priority)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map_or(RuleOutcome::FolderUnavailable, RuleOutcome::Saved))
    }

    pub async fn update_chat_folder_rule(
        &mut self,
        id: Uuid,
        patch: &RulePatch,
    ) -> Result<RuleOutcome, StoreError> {
        if let Some(folder) = patch.folder_id {
            let usable: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM chat_folders WHERE id = $1 AND archived_at IS NULL)",
            )
            .bind(folder)
            .fetch_one(&mut **self)
            .await?;
            if !usable {
                return Ok(RuleOutcome::FolderUnavailable);
            }
        }
        // `$n::bool` flags say whether the nullable matcher is part of the patch.
        let row: Option<ChatFolderRule> = sqlx::query_as(&format!(
            "UPDATE chat_folder_rules SET \
                folder_id = COALESCE($2, folder_id), name = COALESCE($3, name), \
                match_channel = CASE WHEN $4 THEN $5 ELSE match_channel END, \
                match_needs_human = CASE WHEN $6 THEN $7 ELSE match_needs_human END, \
                match_is_hitl = CASE WHEN $8 THEN $9 ELSE match_is_hitl END, \
                match_is_closed = CASE WHEN $10 THEN $11 ELSE match_is_closed END, \
                enabled = COALESCE($12, enabled), priority = COALESCE($13, priority), \
                updated_at = clock_timestamp() \
             WHERE id = $1 RETURNING {RULE_COLS}"
        ))
        .bind(id)
        .bind(patch.folder_id)
        .bind(&patch.name)
        .bind(patch.match_channel.is_some())
        .bind(patch.match_channel.flatten().map(ChatChannel::as_str))
        .bind(patch.match_needs_human.is_some())
        .bind(patch.match_needs_human.flatten())
        .bind(patch.match_is_hitl.is_some())
        .bind(patch.match_is_hitl.flatten())
        .bind(patch.match_is_closed.is_some())
        .bind(patch.match_is_closed.flatten())
        .bind(patch.enabled)
        .bind(patch.priority)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map_or(RuleOutcome::RuleNotFound, RuleOutcome::Saved))
    }

    /// Whether a rule was deleted.
    pub async fn delete_chat_folder_rule(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let done = sqlx::query("DELETE FROM chat_folder_rules WHERE id = $1")
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(done.rows_affected() == 1)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum FolderFilter {
    #[default]
    Any,
    /// TS `folderId=none`: conversations in no folder.
    Unfiled,
    Folder(Uuid),
    /// Conversations in any of these folders, or also in no folder when `unfiled`.
    Among {
        ids: Vec<Uuid>,
        unfiled: bool,
    },
    /// Conversations in some folder.
    Filed,
}

/// Position after which the next page starts: the last row of the previous page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConversationCursor {
    pub needs_human: bool,
    pub last_message_date: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Debug, Clone, Default)]
pub struct ConversationFilter {
    pub folder: FolderFilter,
    /// Any of these channels; empty is every channel.
    pub channels: Vec<ChatChannel>,
    pub needs_human: Option<bool>,
    pub is_hitl: Option<bool>,
    pub is_closed: Option<bool>,
    /// Case-insensitive substring of the display name, the session key or the preview.
    pub search: Option<String>,
    /// Case-insensitive substring of the display name only.
    pub name: Option<String>,
    /// Case-insensitive substring of the session key (the contact's phone on WhatsApp).
    pub phone: Option<String>,
    /// Only conversations assigned to this user (`assigned_to = me`).
    pub assigned_to: Option<Uuid>,
    /// Only conversations nobody is assigned to.
    pub unassigned: bool,
    /// Only conversations assigned to anybody (`assigned=true`, "Equipo"); false is no filter.
    pub assigned: bool,
    /// Only conversations unread for this user (see `chat_assign::unread_sql`).
    pub unread_for: Option<Uuid>,
    /// Arconte scope: only conversations with at least one live Arconte document, narrowed by the
    /// status/supplier of the LATEST document; `search` then reaches the documents too.
    pub arconte: Option<ArconteFilter>,
    pub after: Option<ConversationCursor>,
}

/// The document filters of [`ConversationFilter::arconte`] (all AND, both optional).
#[derive(Debug, Clone, Default)]
pub struct ArconteFilter {
    /// A document status key (`review`, `error`, `approved`, `exported`...).
    pub status: Option<String>,
    /// Case-insensitive substring of the supplier name.
    pub supplier: Option<String>,
}

/// A page and whether more rows follow it (the query reads `limit + 1`, like TS).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub has_more: bool,
}

impl<T> Page<T> {
    pub(crate) fn from_rows(mut rows: Vec<T>, limit: i64) -> Self {
        let has_more = rows.len() as i64 > limit;
        rows.truncate(limit.max(0) as usize);
        Page {
            items: rows,
            has_more,
        }
    }
}

#[derive(Debug, Clone)]
pub struct NewMessage {
    pub text: String,
    pub is_inbound: bool,
    pub is_agent_message: bool,
    pub is_human_message: bool,
    pub display_name: Option<String>,
    pub sent_date: DateTime<Utc>,
    pub source: MessageSource,
}

#[derive(Debug, Clone)]
pub struct NewEvent<'a> {
    pub conversation_id: Uuid,
    pub related_message_id: Option<Uuid>,
    /// `HumanEscalation`, `HumanReturn`, `Rating`, `InterventionRequest`, `Assignment`, `Closed`,
    /// `Reopened` or `InterventionDismissed` (CHECK).
    pub event_type: &'a str,
    pub event_detail: Option<&'a str>,
    pub actor: Option<&'a Actor>,
    pub rating: Option<i16>,
    pub previous_value: Option<&'a str>,
    pub new_value: Option<&'a str>,
    pub source: EventSource,
    /// Idempotency key (unique per tenant); operator-side events use a fresh UUID.
    pub external_id: &'a str,
}

impl TenantTx {
    pub async fn find_chat_conversation(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ChatConversation>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {CONV_COLS} FROM console_conversations WHERE id = $1 AND deleted_at IS NULL"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The conversation of (channel, session key), created when missing. One statement on the
    /// unique (tenant, channel, session_key): two concurrent first messages of one session end in
    /// one row (TS selected then inserted and could create two). An existing one is bumped
    /// (`last_message_date` moves forward to `now`, never back: a late delivery keeps the newer
    /// date, like `touch_chat_conversation`; `display_name`/`subscriber_id` replaced only when
    /// given). A soft-deleted one is revived: `deleted_at` is cleared (the contact wrote again)
    /// and the original row (id, `created_at`, history) is kept, so it reports `created = false`;
    /// `created` is true only when this call inserted the row.
    pub async fn find_or_create_chat_conversation(
        &mut self,
        channel: ChatChannel,
        session_key: &str,
        subscriber_id: Option<&str>,
        display_name: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<(ChatConversation, bool), StoreError> {
        #[derive(FromRow)]
        struct Row {
            #[sqlx(flatten)]
            conversation: ChatConversation,
            created: bool,
        }
        let row: Row = sqlx::query_as(&format!(
            "INSERT INTO console_conversations \
                (id, tenant_id, channel, session_key, subscriber_id, display_name, \
                 last_message_date, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7) \
             ON CONFLICT (tenant_id, channel, session_key) DO UPDATE SET \
                last_message_date = GREATEST(console_conversations.last_message_date, \
                                             EXCLUDED.last_message_date), \
                updated_at = EXCLUDED.updated_at, deleted_at = NULL, \
                subscriber_id = COALESCE(EXCLUDED.subscriber_id, \
                                         console_conversations.subscriber_id), \
                display_name = COALESCE(EXCLUDED.display_name, \
                                        console_conversations.display_name) \
             RETURNING {CONV_COLS}, (xmax = 0) AS created"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(channel.as_str())
        .bind(session_key)
        .bind(subscriber_id)
        .bind(display_name)
        .bind(now)
        .fetch_one(&mut **self)
        .await?;
        Ok((row.conversation, row.created))
    }

    /// Moves the conversation's `last_message_date` forward (never back: a late delivery keeps
    /// the newer date); only an inbound message refreshes the preview (what the CONTACT last said,
    /// TS bridge.writer.ts:145-162). Whether the conversation exists and is not deleted.
    async fn touch_chat_conversation(
        &mut self,
        conversation_id: Uuid,
        message: &NewMessage,
    ) -> Result<bool, StoreError> {
        let touched = sqlx::query(
            "UPDATE console_conversations SET \
                last_message_date = GREATEST(last_message_date, $2), \
                last_message_preview = CASE WHEN $3 THEN left($4, $5) ELSE last_message_preview END, \
                updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(conversation_id)
        .bind(message.sent_date)
        .bind(message.is_inbound)
        .bind(&message.text)
        .bind(PREVIEW_CHARS)
        .execute(&mut **self)
        .await?;
        Ok(touched.rows_affected() == 1)
    }

    /// Inserts the row; with an `external_id` a duplicate of the same conversation inserts
    /// nothing and returns `None`.
    async fn insert_chat_message(
        &mut self,
        conversation_id: Uuid,
        message: &NewMessage,
        external_id: Option<&str>,
    ) -> Result<Option<ChatMessage>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
                is_agent_message, is_human_message, display_name, sent_date, external_id, source) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) \
             ON CONFLICT (tenant_id, conversation_id, external_id) \
                WHERE external_id IS NOT NULL DO NOTHING \
             RETURNING {MESSAGE_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(conversation_id)
        .bind(&message.text)
        .bind(message.is_inbound)
        .bind(message.is_agent_message)
        .bind(message.is_human_message)
        .bind(&message.display_name)
        .bind(message.sent_date)
        .bind(external_id)
        .bind(message.source.as_str())
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Appends a message (no provider id) and, in the same transaction, touches the conversation
    /// (see `touch_chat_conversation`). `None` when the conversation does not exist or is deleted.
    pub async fn append_chat_message(
        &mut self,
        conversation_id: Uuid,
        message: &NewMessage,
    ) -> Result<Option<ChatMessage>, StoreError> {
        if !self
            .touch_chat_conversation(conversation_id, message)
            .await?
        {
            return Ok(None);
        }
        self.insert_chat_message(conversation_id, message, None)
            .await
    }

    /// Appends a message the channel/provider identified by `external_id`, once: a repeated
    /// `external_id` in the conversation returns the stored message with `created = false` and
    /// changes nothing (the same text with another id is a new message). Serialized per
    /// conversation by a row lock, so concurrent duplicates append once. `None` when the
    /// conversation does not exist or is deleted.
    pub async fn append_inbound_idempotent(
        &mut self,
        conversation_id: Uuid,
        external_id: &str,
        message: &NewMessage,
    ) -> Result<Option<(ChatMessage, bool)>, StoreError> {
        let locked: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM console_conversations WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?;
        if locked.is_none() {
            return Ok(None);
        }
        if let Some(stored) = self
            .insert_chat_message(conversation_id, message, Some(external_id))
            .await?
        {
            self.touch_chat_conversation(conversation_id, message)
                .await?;
            return Ok(Some((stored, true)));
        }
        let existing: ChatMessage = sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLS} FROM console_messages \
             WHERE conversation_id = $1 AND external_id = $2"
        ))
        .bind(conversation_id)
        .bind(external_id)
        .fetch_one(&mut **self)
        .await?;
        Ok(Some((existing, false)))
    }
}

/// Which conversations a [`ConversationFilter`] selects (soft-deleted excluded), without the
/// page: `$1`..`$17`, bound by [`bind_conversation_filter`]. The list and the folder counts share
/// it, so they cannot disagree.
fn conversation_where() -> String {
    let unread = unread_sql("console_conversations", "$11");
    let latest = "(SELECT d.{} FROM arconte_documents d \
         WHERE d.conversation_id = console_conversations.id AND d.deleted_at IS NULL \
         ORDER BY d.created_at DESC, d.id DESC LIMIT 1)";
    let (latest_status, latest_supplier) = (
        latest.replacen("{}", "status", 1),
        latest.replacen("{}", "supplier_name", 1),
    );
    format!(
        "deleted_at IS NULL \
         AND ((NOT $1 AND $2::uuid[] IS NULL) OR ($1 AND folder_id IS NULL) \
              OR ($2::uuid[] IS NOT NULL AND folder_id = ANY($2::uuid[]))) \
         AND ($3::text[] IS NULL OR channel = ANY($3::text[])) \
         AND ($4::bool IS NULL OR needs_human_intervention = $4) \
         AND ($5::bool IS NULL OR is_human_in_the_loop = $5) \
         AND ($6::bool IS NULL OR is_closed = $6) \
         AND ($7::text IS NULL \
              OR strpos(lower(COALESCE(display_name, '')), lower($7)) > 0 \
              OR strpos(lower(session_key), lower($7)) > 0 \
              OR strpos(lower(COALESCE(last_message_preview, '')), lower($7)) > 0 \
              OR ($13 AND EXISTS (SELECT 1 FROM arconte_documents d \
                  WHERE d.conversation_id = console_conversations.id \
                    AND d.deleted_at IS NULL \
                    AND (strpos(lower(d.code), lower($7)) > 0 \
                      OR strpos(lower(COALESCE(d.supplier_name, '')), lower($7)) > 0 \
                      OR strpos(lower(COALESCE(d.file_name, '')), lower($7)) > 0)))) \
         AND ($8::uuid IS NULL OR assigned_user_id = $8) \
         AND (NOT $9 OR assigned_user_id IS NULL) \
         AND (NOT $10 OR assigned_user_id IS NOT NULL) \
         AND ($11::uuid IS NULL OR {unread}) \
         AND ($12::text IS NULL OR strpos(lower(COALESCE(display_name, '')), lower($12)) > 0) \
         AND (NOT $13 OR EXISTS (SELECT 1 FROM arconte_documents d \
              WHERE d.conversation_id = console_conversations.id AND d.deleted_at IS NULL)) \
         AND ($14::text IS NULL OR {latest_status} = $14) \
         AND ($15::text IS NULL \
              OR strpos(lower(COALESCE({latest_supplier}, '')), lower($15)) > 0) \
         AND ($16::text IS NULL OR strpos(lower(session_key), lower($16)) > 0) \
         AND (NOT $17 OR folder_id IS NOT NULL)"
    )
}

/// The `$1`..`$17` of [`conversation_where`], in order.
fn bind_conversation_filter<'q, O>(
    query: QueryAs<'q, Postgres, O, PgArguments>,
    filter: &'q ConversationFilter,
) -> QueryAs<'q, Postgres, O, PgArguments> {
    let (unfiled, folders) = match &filter.folder {
        FolderFilter::Any | FolderFilter::Filed => (false, None),
        FolderFilter::Unfiled => (true, None),
        FolderFilter::Folder(id) => (false, Some(vec![*id])),
        FolderFilter::Among { ids, unfiled } => (*unfiled, Some(ids.clone())),
    };
    let channels: Option<Vec<&str>> =
        (!filter.channels.is_empty()).then(|| filter.channels.iter().map(|c| c.as_str()).collect());
    query
        .bind(unfiled)
        .bind(folders)
        .bind(channels)
        .bind(filter.needs_human)
        .bind(filter.is_hitl)
        .bind(filter.is_closed)
        .bind(filter.search.as_deref())
        .bind(filter.assigned_to)
        .bind(filter.unassigned)
        .bind(filter.assigned)
        .bind(filter.unread_for)
        .bind(filter.name.as_deref())
        .bind(filter.arconte.is_some())
        .bind(filter.arconte.as_ref().and_then(|a| a.status.as_deref()))
        .bind(filter.arconte.as_ref().and_then(|a| a.supplier.as_deref()))
        .bind(filter.phone.as_deref())
        .bind(filter.folder == FolderFilter::Filed)
}

impl TenantTx {
    /// Inbox page: needs-human first, then newest, then id (TS conversations.repo.ts:99-107),
    /// soft-deleted rows excluded; `after` is the keyset cursor of the previous page's last row.
    pub async fn list_chat_conversations(
        &mut self,
        filter: &ConversationFilter,
        limit: i64,
    ) -> Result<Page<ChatConversation>, StoreError> {
        let after = filter.after.as_ref();
        let sql = format!(
            "SELECT {CONV_COLS} FROM console_conversations \
             WHERE {matching} \
               AND ($18::int IS NULL \
                    OR (CASE WHEN needs_human_intervention THEN 1 ELSE 0 END, \
                        last_message_date, id) < ($18::int, $19::timestamptz, $20::uuid)) \
             ORDER BY (CASE WHEN needs_human_intervention THEN 1 ELSE 0 END) DESC, \
                      last_message_date DESC, id DESC \
             LIMIT $21",
            matching = conversation_where()
        );
        let rows: Vec<ChatConversation> = bind_conversation_filter(sqlx::query_as(&sql), filter)
            .bind(after.map(|c| i32::from(c.needs_human)))
            .bind(after.map(|c| c.last_message_date))
            .bind(after.map(|c| c.id))
            .bind(limit.max(0) + 1)
            .fetch_all(&mut **self)
            .await?;
        Ok(Page::from_rows(rows, limit))
    }

    /// The active folders with, in `conversation_count`, the conversations of each one that
    /// [`Self::list_chat_conversations`] would list with `filter`, and the unfiled ones. Its
    /// folder and cursor do not apply. `None` is a filter nothing matches: every count is 0.
    pub async fn count_chat_folders_matching(
        &mut self,
        filter: Option<&ConversationFilter>,
    ) -> Result<(Vec<ChatFolder>, i64), StoreError> {
        let mut folders: Vec<ChatFolder> = sqlx::query_as(
            "SELECT id, key, label, sort_order, archived_at, 0::bigint AS conversation_count \
             FROM chat_folders WHERE archived_at IS NULL ORDER BY sort_order, id",
        )
        .fetch_all(&mut **self)
        .await?;
        let Some(filter) = filter else {
            return Ok((folders, 0));
        };
        let filter = ConversationFilter {
            folder: FolderFilter::Any,
            ..filter.clone()
        };
        let sql = format!(
            "SELECT folder_id, count(*) FROM console_conversations \
             WHERE {matching} GROUP BY folder_id",
            matching = conversation_where()
        );
        let counts: Vec<(Option<Uuid>, i64)> =
            bind_conversation_filter(sqlx::query_as(&sql), &filter)
                .fetch_all(&mut **self)
                .await?;
        let mut unfiled = 0;
        for (folder_id, count) in counts {
            match folder_id {
                None => unfiled = count,
                Some(id) => {
                    if let Some(folder) = folders.iter_mut().find(|f| f.id == id) {
                        folder.conversation_count = count;
                    }
                }
            }
        }
        Ok((folders, unfiled))
    }

    /// Messages of a conversation oldest first by (sent_date, id), soft-deleted excluded. `after`
    /// is the (sent_date, id) of the last message the client has: the polling cursor.
    pub async fn list_chat_messages(
        &mut self,
        conversation_id: Uuid,
        after: Option<(DateTime<Utc>, Uuid)>,
        limit: i64,
    ) -> Result<Page<ChatMessage>, StoreError> {
        let rows: Vec<ChatMessage> = sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLS} FROM console_messages \
             WHERE conversation_id = $1 AND deleted_at IS NULL \
               AND ($2::timestamptz IS NULL OR (sent_date, id) > ($2::timestamptz, $3::uuid)) \
             ORDER BY sent_date, id LIMIT $4"
        ))
        .bind(conversation_id)
        .bind(after.map(|a| a.0))
        .bind(after.map(|a| a.1))
        .bind(limit.max(0) + 1)
        .fetch_all(&mut **self)
        .await?;
        Ok(Page::from_rows(rows, limit))
    }

    /// The newest messages of a conversation, or the ones strictly older than `before` (the
    /// (sent_date, id) of the oldest message the client has). Soft-deleted excluded. Picked newest
    /// first by (sent_date, id) and returned oldest first within the page; `has_more` says older
    /// messages exist.
    pub async fn list_chat_messages_before(
        &mut self,
        conversation_id: Uuid,
        before: Option<(DateTime<Utc>, Uuid)>,
        limit: i64,
    ) -> Result<Page<ChatMessage>, StoreError> {
        let rows: Vec<ChatMessage> = sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLS} FROM console_messages \
             WHERE conversation_id = $1 AND deleted_at IS NULL \
               AND ($2::timestamptz IS NULL OR (sent_date, id) < ($2::timestamptz, $3::uuid)) \
             ORDER BY sent_date DESC, id DESC LIMIT $4"
        ))
        .bind(conversation_id)
        .bind(before.map(|a| a.0))
        .bind(before.map(|a| a.1))
        .bind(limit.max(0) + 1)
        .fetch_all(&mut **self)
        .await?;
        let mut page = Page::from_rows(rows, limit);
        page.items.reverse();
        Ok(page)
    }

    /// Appends an event; `None` when the (tenant, external_id) already exists (a replayed
    /// provider event: nothing is written, the transaction stays usable).
    pub async fn record_chat_event(
        &mut self,
        event: &NewEvent<'_>,
    ) -> Result<Option<ChatEvent>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO console_events (id, tenant_id, conversation_id, related_message_id, \
                event_type, event_detail, performed_by, performed_by_name, rating, \
                previous_value, new_value, source_system, external_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) \
             ON CONFLICT (tenant_id, external_id) DO NOTHING RETURNING {EVENT_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(event.conversation_id)
        .bind(event.related_message_id)
        .bind(event.event_type)
        .bind(event.event_detail)
        .bind(event.actor.and_then(|a| a.user_id))
        .bind(event.actor.map(|a| a.name.as_str()))
        .bind(event.rating)
        .bind(event.previous_value)
        .bind(event.new_value)
        .bind(event.source.as_str())
        .bind(event.external_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Events of a conversation, newest first.
    pub async fn list_chat_events(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Vec<ChatEvent>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {EVENT_COLS} FROM console_events WHERE conversation_id = $1 \
             ORDER BY created_at DESC, id DESC"
        ))
        .bind(conversation_id)
        .fetch_all(&mut **self)
        .await?)
    }
}

impl TenantTx {
    /// Turns the human-in-the-loop switch on or off (TS mutations.service.ts:100-135): updates the
    /// flag, bumps `last_message_date` to `now` so the conversation rises in the inbox, and writes
    /// a `HumanEscalation` (on) / `HumanReturn` (off) event with the previous and new value, all
    /// in this transaction under a row lock. `had_human_intervention` becomes true when turned on
    /// and never goes back (TS' `COALESCE(had, true)` never set it). `None` when the
    /// conversation does not exist.
    pub async fn set_chat_hitl(
        &mut self,
        conversation_id: Uuid,
        on: bool,
        actor: &Actor,
        now: DateTime<Utc>,
    ) -> Result<Option<ChatConversation>, StoreError> {
        let previous: Option<bool> = sqlx::query_scalar(
            "SELECT is_human_in_the_loop FROM console_conversations \
             WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        )
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(previous) = previous else {
            return Ok(None);
        };
        let conversation: ChatConversation = sqlx::query_as(&format!(
            "UPDATE console_conversations SET is_human_in_the_loop = $2, \
                had_human_intervention = had_human_intervention OR $2, \
                last_message_date = $3, updated_at = clock_timestamp() \
             WHERE id = $1 RETURNING {CONV_COLS}"
        ))
        .bind(conversation_id)
        .bind(on)
        .bind(now)
        .fetch_one(&mut **self)
        .await?;
        let external_id = Uuid::now_v7().to_string();
        self.record_chat_event(&NewEvent {
            conversation_id,
            related_message_id: None,
            event_type: if on { "HumanEscalation" } else { "HumanReturn" },
            event_detail: None,
            actor: Some(actor),
            rating: None,
            previous_value: Some(&previous.to_string()),
            new_value: Some(&on.to_string()),
            source: EventSource::Agent,
            external_id: &external_id,
        })
        .await?;
        Ok(Some(conversation))
    }

    /// The agent asks for a human (TS `updateConversationNeedsHumanTx`): flags
    /// `needs_human_intervention` and `had_error`, bumps `last_message_date` to `now` and writes
    /// an `InterventionRequest` event with `error_summary` as detail. `None` when missing.
    pub async fn mark_chat_needs_human(
        &mut self,
        conversation_id: Uuid,
        error_summary: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<Option<ChatConversation>, StoreError> {
        let conversation: Option<ChatConversation> = sqlx::query_as(&format!(
            "UPDATE console_conversations SET needs_human_intervention = true, had_error = true, \
                escalation_reason = COALESCE(left($3, 500), escalation_reason), \
                last_message_date = $2, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL RETURNING {CONV_COLS}"
        ))
        .bind(conversation_id)
        .bind(now)
        .bind(error_summary.map(str::trim).filter(|r| !r.is_empty()))
        .fetch_optional(&mut **self)
        .await?;
        if conversation.is_some() {
            let external_id = Uuid::now_v7().to_string();
            self.record_chat_event(&NewEvent {
                conversation_id,
                related_message_id: None,
                event_type: "InterventionRequest",
                event_detail: error_summary,
                actor: None,
                rating: None,
                previous_value: Some("AgentControl"),
                new_value: Some("NeedsHumanIntervention"),
                source: EventSource::Agent,
                external_id: &external_id,
            })
            .await?;
        }
        Ok(conversation)
    }

    /// Ends a wait that asked for a person for `reason` while nobody has taken the chat (not
    /// controlled, not assigned). Whether it ended.
    pub async fn end_chat_wait(
        &mut self,
        conversation_id: Uuid,
        reason: &str,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE console_conversations SET needs_human_intervention = false, \
                escalation_reason = NULL, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND needs_human_intervention \
               AND NOT is_human_in_the_loop AND assigned_user_id IS NULL \
               AND escalation_reason = $2",
        )
        .bind(conversation_id)
        .bind(reason)
        .execute(&mut **self)
        .await?;
        if done.rows_affected() == 0 {
            return Ok(false);
        }
        let external_id = Uuid::now_v7().to_string();
        self.record_chat_event(&NewEvent {
            conversation_id,
            related_message_id: None,
            event_type: "InterventionDismissed",
            event_detail: Some(reason),
            actor: None,
            rating: None,
            previous_value: Some("NeedsHumanIntervention"),
            new_value: Some("AgentControl"),
            source: EventSource::Agent,
            external_id: &external_id,
        })
        .await?;
        Ok(true)
    }

    /// Renames the contact. Metadata, not activity: `last_message_date` stays. Whether anything
    /// matched.
    pub async fn set_chat_display_name(
        &mut self,
        conversation_id: Uuid,
        display_name: &str,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE console_conversations SET display_name = $2, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(conversation_id)
        .bind(display_name)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Appends a `Rating` event (1..5, optional comment; the CHECK refuses other values).
    /// `None` when the conversation does not exist.
    pub async fn add_chat_rating(
        &mut self,
        conversation_id: Uuid,
        rating: i16,
        comment: Option<&str>,
        actor: &Actor,
    ) -> Result<Option<ChatEvent>, StoreError> {
        if self
            .find_chat_conversation(conversation_id)
            .await?
            .is_none()
        {
            return Ok(None);
        }
        let external_id = Uuid::now_v7().to_string();
        // `new_value` is VARCHAR(255): the full comment stays in `event_detail`.
        let short: Option<String> = comment.map(|c| c.chars().take(255).collect());
        self.record_chat_event(&NewEvent {
            conversation_id,
            related_message_id: None,
            event_type: "Rating",
            event_detail: comment,
            actor: Some(actor),
            rating: Some(rating),
            previous_value: None,
            new_value: short.as_deref(),
            source: EventSource::Agent,
            external_id: &external_id,
        })
        .await
    }
}

impl TenantTx {
    /// Files a conversation in a folder (or takes it out with `None`). A target folder must exist
    /// in this tenant and not be archived. Does not touch `last_message_date`.
    pub async fn move_chat_conversation(
        &mut self,
        conversation_id: Uuid,
        folder_id: Option<Uuid>,
    ) -> Result<MoveOutcome, StoreError> {
        if self
            .find_chat_conversation(conversation_id)
            .await?
            .is_none()
        {
            return Ok(MoveOutcome::ConversationNotFound);
        }
        if let Some(folder) = folder_id {
            let usable: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM chat_folders WHERE id = $1 AND archived_at IS NULL)",
            )
            .bind(folder)
            .fetch_one(&mut **self)
            .await?;
            if !usable {
                return Ok(MoveOutcome::FolderUnavailable);
            }
        }
        sqlx::query(
            "UPDATE console_conversations SET folder_id = $2, updated_at = clock_timestamp() \
             WHERE id = $1",
        )
        .bind(conversation_id)
        .bind(folder_id)
        .execute(&mut **self)
        .await?;
        Ok(MoveOutcome::Moved)
    }

    /// The folder the first matching rule picks for the conversation: enabled rules whose folder
    /// is not archived, highest priority first (ties: newest rule), every non-null matcher equal
    /// to the conversation's value (TS folders.service.ts:105-130). `None` when none matches.
    pub async fn match_chat_folder(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT r.folder_id FROM chat_folder_rules r \
             JOIN chat_folders f ON f.id = r.folder_id AND f.tenant_id = r.tenant_id \
             JOIN console_conversations c ON c.id = $1 AND c.deleted_at IS NULL \
             WHERE r.enabled AND f.archived_at IS NULL \
               AND (r.match_channel IS NULL OR r.match_channel = c.channel) \
               AND (r.match_needs_human IS NULL \
                    OR r.match_needs_human = c.needs_human_intervention) \
               AND (r.match_is_hitl IS NULL OR r.match_is_hitl = c.is_human_in_the_loop) \
               AND (r.match_is_closed IS NULL OR r.match_is_closed = c.is_closed) \
             ORDER BY r.priority DESC, r.id DESC LIMIT 1",
        )
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Re-files the conversation by the rules: the matched folder when it differs from the
    /// current one; no match (or already there) changes nothing. Returns the folder it was moved
    /// to, `None` when nothing moved.
    pub async fn apply_chat_folder_rules(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        let Some(conversation) = self.find_chat_conversation(conversation_id).await? else {
            return Ok(None);
        };
        let Some(target) = self.match_chat_folder(conversation_id).await? else {
            return Ok(None);
        };
        if conversation.folder_id == Some(target) {
            return Ok(None);
        }
        self.move_chat_conversation(conversation_id, Some(target))
            .await?;
        Ok(Some(target))
    }
}
