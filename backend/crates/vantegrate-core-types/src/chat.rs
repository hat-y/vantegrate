//! Chat console contract (T61, S35, S37, ADR-0001 D54): the DTOs of `/api/chat/*` and the
//! capability keys that gate it. Responses only; request bodies are parsed by the API.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::arconte_console::{ArconteConsoleCounts, ArconteLatestDocument};
use crate::settings::PublicBrandDto;

/// Tool keys of the console. The TS permissions `chat:{read,send,take_control,return_control}`
/// became tools granted with `:execute` (a tool has one action; adding actions needs a
/// migration of the grants CHECK); `transfer` (assign) is split from `send`. Granted to every set holding `setup:manage` by the seed.
pub const TOOL_READ: &str = "chat-console-read";
pub const TOOL_SEND: &str = "chat-console-send";
pub const TOOL_TAKE_CONTROL: &str = "chat-console-take-control";
pub const TOOL_RETURN_CONTROL: &str = "chat-console-return-control";
pub const TOOL_TRANSFER: &str = "chat-console-transfer";
/// Close and reopen a conversation (Salesforce `setClosed`). Added with the conversation header.
pub const TOOL_CLOSE: &str = "chat-console-close";
/// Dismiss ("Descartar") a pending request for a person (Salesforce `dismissIntervention`).
pub const TOOL_DISMISS: &str = "chat-console-dismiss";
/// «Resumir conversaciones con IA»: a paid call, not reading (sellium-records S20). Not one of
/// [`CONSOLE_TOOLS`]: the seed never adds it to a set that already exists.
pub const TOOL_SUMMARIZE: &str = "chat-console-summarize";
pub const CONSOLE_TOOLS: [&str; 7] = [
    TOOL_READ,
    TOOL_SEND,
    TOOL_TAKE_CONTROL,
    TOOL_RETURN_CONTROL,
    TOOL_TRANSFER,
    TOOL_CLOSE,
    TOOL_DISMISS,
];

/// Hours a WhatsApp customer-service window stays open after the customer's last message.
pub const REPLY_WINDOW_HOURS: i64 = 24;

/// Hours since the last activity during which a conversation can be taken or answered (TS
/// `INTERVENTION_WINDOW_MS`).
pub const INTERVENTION_WINDOW_HOURS: i64 = 24;
/// Longest operator message, in characters (TS `HumanSendSchema`).
pub const MAX_MESSAGE_CHARS: usize = 20_000;
/// Longest contact display name, in characters.
pub const MAX_DISPLAY_NAME_CHARS: usize = 200;
/// Longest rating comment, in characters.
pub const MAX_COMMENT_CHARS: usize = 2000;
/// Longest assignment group key, in characters.
pub const MAX_GROUP_CHARS: usize = 100;

/// Who answers the customer now (the "AI state" of the header strip).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatAiState {
    /// The agent (bot) answers.
    Bot,
    /// A person has the conversation (human in the loop).
    Human,
    /// The bot asked for a person and is silent until somebody takes or dismisses the request.
    Paused,
}

/// The integration line a conversation came through.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatLineDto {
    pub id: String,
    /// The line's display name.
    pub label: String,
}

/// The customer-service reply window of a conversation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatReplyWindowDto {
    /// Last customer message + 24 h (ISO 8601); `null` when the customer never wrote.
    #[serde(rename = "closesAt")]
    pub closes_at: Option<String>,
    /// Whether `closesAt` is still in the future when the response was built.
    pub open: bool,
}

/// The record linked to a conversation (Salesforce "Ver registro").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatRelatedRecordDto {
    #[serde(rename = "objectApiName")]
    pub object_api_name: String,
    pub id: String,
    pub name: String,
}

/// Average and number of the ratings of a conversation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChatRatingStatsDto {
    /// Mean of the 1-5 ratings, rounded to two decimals.
    pub average: f64,
    #[typeshare(serialized_as = "u32")]
    pub count: i64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChatConversationDto {
    pub id: String,
    /// The channel's identifier of the contact (phone number, subscriber or web session).
    #[serde(rename = "sessionKey")]
    pub session_key: String,
    /// Same value as `sessionKey` (the TS name the web client reads).
    #[serde(rename = "phoneNumber")]
    pub phone_number: String,
    #[serde(rename = "subscriberId")]
    pub subscriber_id: Option<String>,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    /// `Whatsapp`, `Instagram`, `TikTok`, `Web` or `Email` (receive-only).
    pub channel: String,
    #[serde(rename = "isHumanInTheLoop")]
    pub is_human_in_the_loop: bool,
    #[serde(rename = "needsHumanIntervention")]
    pub needs_human_intervention: bool,
    #[serde(rename = "hadHumanIntervention")]
    pub had_human_intervention: bool,
    #[serde(rename = "isClosed")]
    pub is_closed: bool,
    #[serde(rename = "closedAt")]
    pub closed_at: Option<String>,
    #[serde(rename = "lastMessageDate")]
    pub last_message_date: String,
    #[serde(rename = "lastMessagePreview")]
    pub last_message_preview: Option<String>,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    /// Latest rating 1-5, `null` when never rated.
    pub rating: Option<i16>,
    /// Operator in charge (S37); `null` when nobody is.
    #[serde(rename = "assignedUserId")]
    pub assigned_user_id: Option<String>,
    #[serde(rename = "assignedUserName")]
    pub assigned_user_name: Option<String>,
    #[serde(rename = "assignmentGroupKey")]
    pub assignment_group_key: Option<String>,
    #[serde(rename = "assignedAt")]
    pub assigned_at: Option<String>,
    /// Has an inbound message newer than the caller's read marker.
    #[serde(rename = "isUnread")]
    pub is_unread: bool,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    /// Integration line the conversation came through; `null` for web chat (and for history that
    /// predates the line being stored).
    #[serde(rename = "channelLine")]
    pub channel_line: Option<ChatLineDto>,
    /// Segment of the contact; `null` unless set (Salesforce shows it behind a flag).
    pub segment: Option<String>,
    /// 24 h reply window from the last inbound message; `null` for channels without one (web).
    #[serde(rename = "replyWindow")]
    pub reply_window: Option<ChatReplyWindowDto>,
    /// Whether the header offers "Llamar". Always `false`: the backend has no calling capability.
    #[serde(rename = "callsEnabled")]
    pub calls_enabled: bool,
    /// Linked record; always `null` today: conversations are not linked to a Customer.
    #[serde(rename = "relatedRecord")]
    pub related_record: Option<ChatRelatedRecordDto>,
    #[serde(rename = "aiState")]
    pub ai_state: ChatAiState,
    /// Why the bot asked for a person; `null` when no request is pending.
    #[serde(rename = "escalationReason")]
    pub escalation_reason: Option<String>,
    /// Average and count of all ratings; `null` when never rated. `rating` keeps the latest one.
    #[serde(rename = "ratingStats")]
    pub rating_stats: Option<ChatRatingStatsDto>,
    /// Arconte mode (`scope=arconte`) only: the newest live document of the conversation.
    #[serde(rename = "latestDocument", skip_serializing_if = "Option::is_none")]
    pub latest_document: Option<ArconteLatestDocument>,
    /// Arconte mode only: how many live documents the conversation carries.
    #[serde(rename = "documentCount", skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<i32>")]
    pub document_count: Option<i64>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChatConversationPageDto {
    pub conversations: Vec<ChatConversationDto>,
    /// Pass it as `cursor` for the next page; `null` on the last page.
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatMessageDto {
    pub id: String,
    #[serde(rename = "conversationId")]
    pub conversation_id: String,
    pub text: String,
    #[serde(rename = "isInbound")]
    pub is_inbound: bool,
    #[serde(rename = "isAgentMessage")]
    pub is_agent_message: bool,
    #[serde(rename = "isHumanMessage")]
    pub is_human_message: bool,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    #[serde(rename = "sentDate")]
    pub sent_date: String,
    /// `channel`, `bot`, `human` or `system`.
    pub source: String,
    /// Outbox state of a message to deliver (`pending`, `sending`, `sent`, `failed`, `dead`);
    /// `null` for inbound messages.
    #[serde(rename = "deliveryStatus")]
    pub delivery_status: Option<String>,
    /// When the provider reported the message delivered to the customer's device (ISO 8601).
    #[serde(rename = "deliveredAt")]
    pub delivered_at: Option<String>,
    /// When the customer read it (ISO 8601).
    #[serde(rename = "readAt")]
    pub read_at: Option<String>,
    /// Why delivery failed (`failed`: will be retried or needs a manual retry; `dead`: given up),
    /// e.g. `131047: outside the 24 h window`; `null` otherwise.
    #[serde(rename = "lastError")]
    pub last_error: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatMessagePageDto {
    /// Oldest first, also with `order=desc` (which picks the newest page).
    pub messages: Vec<ChatMessageDto>,
    /// More messages follow this page: pass it as `cursor`; `null` on the last page. With
    /// `order=desc` it is the position of the first (oldest) message of the page: pass it as
    /// `cursor` with `order=desc` to load the page of older messages.
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
    /// Position of the last message returned (`null` for an empty page): pass it as `cursor` to
    /// poll for newer messages.
    #[serde(rename = "latestCursor")]
    pub latest_cursor: Option<String>,
}

/// The view bar counts of the caller, over open conversations.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ChatViewCountsDto {
    /// Assigned to the caller ("Mías").
    #[typeshare(serialized_as = "u32")]
    pub mine: i64,
    #[typeshare(serialized_as = "u32")]
    pub unassigned: i64,
    /// Assigned to anybody ("Equipo").
    #[typeshare(serialized_as = "u32")]
    pub assigned: i64,
    #[serde(rename = "needsHuman")]
    #[typeshare(serialized_as = "u32")]
    pub needs_human: i64,
    /// Human-in-the-loop off ("Con el agente").
    #[serde(rename = "withAgent")]
    #[typeshare(serialized_as = "u32")]
    pub with_agent: i64,
    #[typeshare(serialized_as = "u32")]
    pub unread: i64,
    #[typeshare(serialized_as = "u32")]
    pub open: i64,
    /// Conversations per Arconte view: only with `scope=arconte` (or a tenant without Sellium chat).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arconte: Option<ArconteConsoleCounts>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFolderDto {
    pub id: String,
    pub key: String,
    pub label: String,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    #[serde(rename = "archivedAt")]
    pub archived_at: Option<String>,
    #[serde(rename = "conversationCount")]
    #[typeshare(serialized_as = "u32")]
    pub conversation_count: i64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFoldersDto {
    pub folders: Vec<ChatFolderDto>,
    /// Live conversations in no folder (T68, D63); computed in SQL (closed ones included, soft-deleted not).
    #[serde(rename = "unfiledCount")]
    #[typeshare(serialized_as = "u32")]
    pub unfiled_count: i64,
}

/// A person a conversation can be assigned to (T68, D63): an active user of the tenant holding
/// `tool.chat-console-send:execute` or `tool.chat-console-take-control:execute`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatOperatorDto {
    pub id: String,
    pub name: String,
    pub email: String,
    /// Address of the person's photo (`GET`, signed in), `null` without one.
    #[serde(rename = "photoUrl")]
    pub photo_url: Option<String>,
}

/// Answer of `GET /api/chat/operators`; `currentUserId` lets the UI offer "assign to me".
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatOperatorsDto {
    pub operators: Vec<ChatOperatorDto>,
    #[serde(rename = "currentUserId")]
    pub current_user_id: String,
}

/// Body of `POST /api/chat/conversations/{id}/assign`. `userId` is required: a user id or `null`
/// (unassign). `group` is optional: absent keeps the current group, `null` clears it, text sets it.
/// (typeshare renders both as optional members; `userId` may not be omitted.) Parsed strictly by
/// the API (unknown members are 400); this type documents the contract.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatAssignRequestDto {
    #[serde(rename = "userId")]
    pub user_id: Option<String>,
    pub group: Option<String>,
}

/// Body of `POST /api/chat/conversations/{id}/read`: `upTo` is the RFC 3339 `sentDate` of the
/// newest inbound message the user has seen.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatReadRequestDto {
    #[serde(rename = "upTo")]
    pub up_to: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatDisplayNameDto {
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatRatingDto {
    pub id: String,
    #[serde(rename = "conversationId")]
    pub conversation_id: String,
    pub rating: i16,
    pub comment: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFolderMoveDto {
    pub id: String,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
}

/// Whether the contact of a conversation is blocked.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatBlockStateDto {
    pub blocked: bool,
}

/// One active blocked contact.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatBlockedContactDto {
    pub id: String,
    pub channel: String,
    #[serde(rename = "sessionKey")]
    pub session_key: String,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    #[serde(rename = "blockedAt")]
    pub blocked_at: String,
}

/// Active blocked contacts, newest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatBlockedListDto {
    pub contacts: Vec<ChatBlockedContactDto>,
}

/// The Customer record that matches a WhatsApp conversation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatCustomerLinkDto {
    pub id: String,
    pub name: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatReadDto {
    pub id: String,
    /// Still unread for the caller after the marker moved (newer inbound messages exist).
    #[serde(rename = "isUnread")]
    pub is_unread: bool,
}

/// Longest folder key (TS `folderKey`); `^[a-z][a-z0-9_-]*$`, at least 2 characters.
pub const MAX_FOLDER_KEY_CHARS: usize = 64;
/// Longest folder label and rule name, in characters.
pub const MAX_FOLDER_LABEL_CHARS: usize = 120;

/// A folder as the admin sees it (T62, ADR-0001 D58): archived ones included.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFolderAdminDto {
    pub id: String,
    pub key: String,
    pub label: String,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    #[serde(rename = "archivedAt")]
    pub archived_at: Option<String>,
    /// Live conversations filed in the folder; only on the list (TS `listFolders`).
    #[serde(rename = "conversationCount", skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<u32>")]
    pub conversation_count: Option<i64>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFoldersAdminDto {
    pub folders: Vec<ChatFolderAdminDto>,
    /// Live conversations in no folder.
    #[serde(rename = "unfiledCount")]
    #[typeshare(serialized_as = "u32")]
    pub unfiled_count: i64,
}

/// An auto-filing rule: every non-null `match*` must equal the conversation's value.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatFolderRuleDto {
    pub id: String,
    #[serde(rename = "folderId")]
    pub folder_id: String,
    pub name: String,
    /// `Whatsapp`, `Instagram`, `TikTok` or `Web`.
    #[serde(rename = "matchChannel")]
    pub match_channel: Option<String>,
    #[serde(rename = "matchNeedsHuman")]
    pub match_needs_human: Option<bool>,
    #[serde(rename = "matchIsHitl")]
    pub match_is_hitl: Option<bool>,
    #[serde(rename = "matchIsClosed")]
    pub match_is_closed: Option<bool>,
    pub enabled: bool,
    pub priority: i32,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

// ---- Public web chat (T64, ADR-0001 D59) -------------------------------------------------------

/// Longest widget session id, in characters: the `session_key` column is `VARCHAR(100)` (TS allowed 200;
/// a widget session is a UUID, 36).
pub const MAX_WEB_SESSION_CHARS: usize = 100;
/// Longest name a visitor of a web channel gives.
pub const MAX_WEB_VISITOR_NAME_CHARS: usize = 80;
/// Longest `Idempotency-Key` of `POST /api/chat/send`, in characters.
pub const MAX_IDEMPOTENCY_KEY_CHARS: usize = 200;

/// Answer of `POST /api/chat/send`: the message was stored and, unless a person has the
/// conversation, the bot was queued. The bot's reply is NOT here: read it from
/// `GET /api/chat/messages` (D59).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebChatSendDto {
    #[serde(rename = "conversationId")]
    pub conversation_id: String,
    /// The stored message (the same one again when the `Idempotency-Key` was replayed).
    #[serde(rename = "messageId")]
    pub message_id: String,
    /// Always `queued`.
    pub status: String,
    /// A person has the conversation: no bot reply is coming, an operator will answer.
    #[serde(rename = "humanInTheLoop")]
    pub human_in_the_loop: bool,
}

/// `GET /api/chat/channel?channelKey=`: what the page of a web chat needs, public.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebChatChannelDto {
    /// The company as its sign-in page shows it.
    pub brand: PublicBrandDto,
    /// The hosts the chat may appear on (`frame-ancestors`).
    pub sites: Vec<String>,
    /// Whether it takes messages: it has at least one site.
    pub open: bool,
    /// The colour the company chose, `#rrggbb`; `null` = the platform's.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "accentColor")]
    pub accent_color: Option<String>,
}

/// One message of the public web chat. No internal ids of the console beyond the message id.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebChatMessageDto {
    pub id: String,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    /// Always `Web`.
    pub channel: String,
    /// `inbound` (from the visitor) or `outbound` (bot or operator): the TS widget shape.
    pub direction: String,
    /// `client`, `bot` or `human`.
    pub author: String,
    pub content: String,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    /// ISO 8601.
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

/// Answer of `GET /api/chat/messages`: oldest first. Poll with `since = latestCursor` of the last
/// answer that had messages; an unknown session is an empty page, never a 404.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebChatMessagesDto {
    pub messages: Vec<WebChatMessageDto>,
    /// More messages follow this page: pass it as `since`; `null` on the last page.
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
    /// Position of the last message returned (`null` for an empty page): pass it as `since`.
    #[serde(rename = "latestCursor")]
    pub latest_cursor: Option<String>,
}

/// Token counts of the summary call (`null` when the provider did not report them).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatSummaryUsageDto {
    #[serde(rename = "promptTokens")]
    pub prompt_tokens: Option<u32>,
    #[serde(rename = "completionTokens")]
    pub completion_tokens: Option<u32>,
}

/// Answer of `POST /api/chat/conversations/{id}/summarize` (T65, ADR-0001 D60): plain text,
/// generated on demand and never stored.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatSummaryDto {
    pub summary: String,
    /// The model the provider reports having used.
    pub model: Option<String>,
    pub usage: ChatSummaryUsageDto,
}
