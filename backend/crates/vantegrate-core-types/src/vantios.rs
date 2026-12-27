//! VantiOS contract (S8): threads, messages, run requests, SSE events, pending actions, tenant
//! settings and client-profile versions, for `/api/v1/ai/*` and the Setup screens.
//!
//! Casing: REST DTOs are `camelCase` like the rest of this crate. SSE event payloads keep the
//! `snake_case` field names of the plan (`call_id`, `message_id`, `duration_ms`) because the
//! stored `ai_run_events.payload` rows and the chat client already use them. Timestamps are
//! RFC 3339 strings, ids are UUID strings, money is integer cents (never a float).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// Tool keys of VantiOS, granted as `tool.<key>:execute` (a tool has one action, so "use" and
/// "see consumption" are execute grants of their own tool, like the chat console tools).
/// `vantios` opens and uses the chat at all; it gates every `/api/v1/ai/*` route.
pub const TOOL_VANTIOS: &str = "vantios";
/// Attach files to a message (S8 of vantios-knowledge): images, PDF, Word, spreadsheets and plain text. Needs
/// the tenant setting `attachments_enabled` too.
pub const TOOL_ATTACHMENTS: &str = "vantios-attachments";
/// Send voice notes (S8 of vantios-knowledge): the audio is transcribed once and discarded. Needs
/// the tenant setting `voice_enabled` too.
pub const TOOL_VOICE: &str = "vantios-voice";
/// See the consumption (usage and cost) of VantiOS.
pub const TOOL_USAGE: &str = "vantios-usage";
/// See and change the models VantiOS runs on (Setup > VantiOS > Modelos, S26). A normal grant:
/// setup managers get it from the seed and Permission sets assign or remove it like any other.
pub const TOOL_MODELS: &str = "vantios-models";
/// Read other people's VantiOS conversations to diagnose them and export them (Setup > VantiOS >
/// Conversaciones, S27/S30). A normal grant like the models one: setup managers get it from the
/// seed and Permission sets assign or remove it. Every opening and export is audited.
pub const TOOL_CONVERSATIONS: &str = "vantios-conversations";
/// Search the knowledge base (`kb.search`, S1/S2): offered only to who holds it. A normal grant
/// like the models one: setup managers get it from the seed, migration 0059 gives it to every set
/// that already holds `tool.vantios:execute`, and Permission sets assign or remove it.
pub const TOOL_KNOWLEDGE: &str = "vantios-knowledge";
/// Read grants per app (S6 of vantios-knowledge): each group of read tools needs its own grant IN
/// ADDITION to the capability of the screen, so an administrator can take away, say, Arconte
/// queries from one person. Setup managers get them from the seed, migration 0060 gives them to
/// every set that already holds `tool.vantios:execute`, and Permission sets assign or remove them.
/// Arconte: `arconte.list_docs`, `get_doc`, `insights`, `purchase_prices`.
pub const TOOL_ARCONTE_READ: &str = "vantios-arconte-read";
/// Sellium: `sellium.panel`, `sellium.sales`.
pub const TOOL_SELLIUM_READ: &str = "vantios-sellium-read";
/// Chat console: `console.read_panel`, `summarize_thread`, `list_threads`.
pub const TOOL_CONSOLE_READ: &str = "vantios-console-read";
/// Records: `records.list`, `records.get`, `meta.describe_object`.
pub const TOOL_RECORDS_READ: &str = "vantios-records-read";
/// Generate interactive visual statistics (`ui.render_stats`) and manage saved reports.
pub const TOOL_VISUAL_STATS: &str = "vantios-visual-stats";
/// Users read tools (`users.list`, `users.get`), in addition to `setup:manage`.
pub const TOOL_USERS_READ: &str = "vantios-users-read";
pub const VANTIOS_TOOLS: [&str; 13] = [
    TOOL_VANTIOS,
    TOOL_ATTACHMENTS,
    TOOL_VOICE,
    TOOL_USAGE,
    TOOL_MODELS,
    TOOL_CONVERSATIONS,
    TOOL_KNOWLEDGE,
    TOOL_ARCONTE_READ,
    TOOL_SELLIUM_READ,
    TOOL_CONSOLE_READ,
    TOOL_RECORDS_READ,
    TOOL_VISUAL_STATS,
    TOOL_USERS_READ,
];

// One grant per write action (S13), `tool.vantios-<app>-<action>:execute`, assigned in Permission
// sets like any other permission. VantiOS proposes an action only to someone who holds its grant
// AND the capability of the screen. They are NOT part of `VANTIOS_TOOLS`: the seed gives that
// list to setup managers, never these.
pub const TOOL_ARCONTE_APPROVE: &str = "vantios-arconte-approve";
pub const TOOL_ARCONTE_REPROCESS: &str = "vantios-arconte-reprocess";
pub const TOOL_ARCONTE_EXPORT: &str = "vantios-arconte-export";
pub const TOOL_ARCONTE_EDIT_FIELDS: &str = "vantios-arconte-edit-fields";
pub const TOOL_CONSOLE_ASSIGN: &str = "vantios-console-assign";
pub const TOOL_CONSOLE_CLOSE: &str = "vantios-console-close";
pub const TOOL_CONSOLE_REOPEN: &str = "vantios-console-reopen";
pub const TOOL_CONSOLE_TAKE_CONTROL: &str = "vantios-console-take-control";
pub const TOOL_CONSOLE_RETURN_CONTROL: &str = "vantios-console-return-control";
pub const TOOL_RECORDS_CREATE: &str = "vantios-records-create";
pub const TOOL_RECORDS_UPDATE: &str = "vantios-records-update";
pub const TOOL_RECORDS_DELETE: &str = "vantios-records-delete";
pub const TOOL_RECORDS_RESTORE: &str = "vantios-records-restore";
pub const TOOL_ORDERS_CONFIRM: &str = "vantios-orders-confirm";
pub const TOOL_ORDERS_CANCEL: &str = "vantios-orders-cancel";
pub const TOOL_ORDERS_ROLLBACK: &str = "vantios-orders-rollback";
pub const TOOL_ORDERS_SHIP: &str = "vantios-orders-ship";
pub const TOOL_ORDERS_DELIVER: &str = "vantios-orders-deliver";
/// Creating an order with its products and changing the products of a draft, one grant.
pub const TOOL_ORDERS_WRITE: &str = "vantios-orders-write";
pub const TOOL_USERS_CREATE: &str = "vantios-users-create";
/// Bringing products or customers in from an attached spreadsheet.
pub const TOOL_VANTIOS_IMPORT: &str = "vantios-sellium-import";
/// Every action grant, in the order of the actions catalogue.
pub const VANTIOS_ACTION_TOOLS: [&str; 21] = [
    TOOL_ARCONTE_APPROVE,
    TOOL_ARCONTE_REPROCESS,
    TOOL_ARCONTE_EXPORT,
    TOOL_ARCONTE_EDIT_FIELDS,
    TOOL_CONSOLE_ASSIGN,
    TOOL_CONSOLE_CLOSE,
    TOOL_CONSOLE_REOPEN,
    TOOL_CONSOLE_TAKE_CONTROL,
    TOOL_CONSOLE_RETURN_CONTROL,
    TOOL_RECORDS_CREATE,
    TOOL_RECORDS_UPDATE,
    TOOL_RECORDS_DELETE,
    TOOL_RECORDS_RESTORE,
    TOOL_ORDERS_CONFIRM,
    TOOL_ORDERS_CANCEL,
    TOOL_ORDERS_ROLLBACK,
    TOOL_ORDERS_SHIP,
    TOOL_ORDERS_DELIVER,
    TOOL_ORDERS_WRITE,
    TOOL_VANTIOS_IMPORT,
    TOOL_USERS_CREATE,
];

/// One conversation of the caller (`GET /api/v1/ai/threads/:id`, `POST .../threads`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosThreadDto {
    pub id: String,
    pub title: Option<String>,
    /// The app the thread was opened from, when known.
    pub app_slug: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A thread with its messages, oldest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosThreadDetailDto {
    pub id: String,
    pub title: Option<String>,
    pub app_slug: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub messages: Vec<VantiosMessageDto>,
}

/// `user`, `assistant` or `tool`.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosRole {
    User,
    Assistant,
    Tool,
}

/// One message of a thread.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosMessageDto {
    pub id: String,
    pub role: VantiosRole,
    pub content: String,
    /// The tools the assistant used to answer, in call order. Empty for user messages.
    pub tool_trace: Vec<VantiosToolTraceDto>,
    pub created_at: String,
    /// The person's own thumb on this answer (S28); absent when there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<VantiosFeedbackDto>,
    /// The files that came with this message (user messages only); absent when there are none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<VantiosAttachmentDto>>,
    /// Seconds the voice note lasted, when this user message was a voice note (its `content` is
    /// the transcript); absent for typed messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_seconds: Option<u32>,
    /// Declarative visual statistics reports generated during this turn; absent when none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_reports: Option<Vec<VantiosVisualReportDto>>,
}

/// At most this many files travel with one message.
pub const ATTACHMENT_MAX_FILES: usize = 5;

/// What the Composer may offer for attaching (`GET /api/v1/ai/attachments/config`). The backend
/// decides: `enabled` is the tenant setting AND the caller's grant `tool.vantios-attachments`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosAttachmentConfigDto {
    pub enabled: bool,
    /// Largest file, in whole MiB (the tenant setting, capped by the storage ceiling).
    pub max_mb: u32,
    /// Most files per message.
    pub max_files: u32,
    /// Accepted media types (the real type is checked on the bytes, not on this list).
    pub accept: Vec<String>,
}

/// A file attached to a message. `kind` is `image`, `pdf`, `docx` or `text`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosAttachmentDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub content_type: String,
    #[typeshare(serialized_as = "i32")]
    pub size_bytes: i64,
}

/// What the Composer may offer for voice notes (`GET /api/v1/ai/voice/config`). The backend
/// decides: `enabled` is the tenant setting `voice_enabled` AND the caller's grant
/// `tool.vantios-voice:execute` AND a configured transcription provider.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVoiceConfigDto {
    pub enabled: bool,
    /// Longest voice note, in seconds (the tenant setting, 1..=600).
    pub max_seconds: u32,
    /// Accepted media types (the real type is checked on the bytes, not on this list).
    pub accept: Vec<String>,
}

/// Answer of `POST /api/v1/ai/threads/:id/voice`: the transcript, to be sent as the text of the
/// message (with `voiceSeconds`). The audio is not kept.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVoiceTranscriptDto {
    pub text: String,
    /// Length of the note in seconds (what the recording reported, or the provider when it says).
    pub seconds: u32,
    /// The transcript was longer than a message can be (8 000 characters) and was cut.
    pub truncated: bool,
}

/// One tool call of an assistant message ("Usó N herramientas · X s").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosToolTraceDto {
    pub call_id: String,
    pub tool: String,
    pub label: String,
    pub status: VantiosToolStatus,
    pub duration_ms: u32,
    pub summary: String,
    /// Short Spanish labels of where the data came from (citations of the answer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<String>>,
}

/// Outcome of a tool call.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosToolStatus {
    Ok,
    Error,
}

/// Body of `POST /api/v1/ai/threads/:id/runs`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosRunRequest {
    pub text: String,
    #[serde(default)]
    pub context: Option<VantiosRunContext>,
    /// Ids of files uploaded to this conversation (`POST /threads/:id/attachments`) that travel
    /// with the message; at most [`ATTACHMENT_MAX_FILES`].
    #[serde(default)]
    pub attachment_ids: Option<Vec<String>>,
    /// Set when `text` is the transcript of a voice note (`POST /threads/:id/voice`): the message
    /// is stored marked as a voice note of this many seconds. Needs the voice grant and setting.
    #[serde(default)]
    pub voice_seconds: Option<u32>,
}

/// Where the person is when asking (the chip over the composer).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosRunContext {
    pub app: String,
    pub tab: String,
    #[serde(default)]
    pub component_key: Option<String>,
    #[serde(default)]
    pub record_id: Option<String>,
}

/// The events of a run. On the wire each is `event: <NAME>` and `data: <payload JSON>`; the
/// adjacently tagged form `{ "event": NAME, "data": payload }` is the same pair in one value.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", content = "data", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum VantiosEvent {
    ToolCallStart {
        call_id: String,
        tool: String,
        label: String,
    },
    ToolCallResult {
        call_id: String,
        status: VantiosToolStatus,
        duration_ms: u32,
        summary: String,
    },
    TextMessageDelta {
        message_id: String,
        delta: String,
    },
    ActionConfirmRequired {
        pending_action_id: String,
        tool: String,
        title: String,
        summary: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        card: Option<Box<VantiosCardDto>>,
    },
    VisualReport {
        report: Box<VantiosVisualReportDto>,
    },
    RunFinished {
        message_id: String,
        model: String,
        latency_ms: u32,
        /// Milliseconds from the start of the run to the first text delta (S4 first-token p50).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ttft_ms: Option<u32>,
    },
    RunError {
        code: String,
        message: String,
        retryable: bool,
    },
}

/// A write the assistant proposed and a person has to confirm.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosPendingActionDto {
    pub id: String,
    pub tool: String,
    pub title: String,
    pub summary: String,
    pub status: VantiosPendingStatus,
    pub expires_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<VantiosCardDto>,
}

/// One name and value of a card; `before` only where something is changed.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosCardFieldDto {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    pub value: String,
}

/// One product of a card of an order.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosCardLineDto {
    /// `added`, `changed` or `removed`; absent when the line is simply part of a new order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<String>,
    pub name: String,
    pub quantity: u32,
    /// The quantity before a `changed` line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<u32>,
    /// Amounts as a person reads them; absent for who may not read prices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_price: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtotal: Option<String>,
}

/// A link of a card, inside the app.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosCardLinkDto {
    pub label: String,
    pub href: String,
}

/// A proposal in parts, to be read at a glance. The `summary` text says the same for who only
/// reads text.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosCardDto {
    /// What kind of record it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<VantiosCardLineDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notices: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<VantiosCardFieldDto>,
    /// Cards of the same thing: a later one takes the place of the earlier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// The screen where the proposal can be looked at before confirming.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<VantiosCardLinkDto>,
}

/// What confirming or rejecting a pending action answers.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosActionDecisionDto {
    /// `confirmed` or `rejected`.
    pub status: VantiosPendingStatus,
    /// One Spanish line about what happened ("Documento DOC-2026-104 aprobado.").
    pub result_summary: String,
}

/// Lifecycle of a pending action.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosPendingStatus {
    Pending,
    Confirmed,
    Rejected,
    Expired,
}

/// What the tenant does when the monthly budget is spent.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosLimitAction {
    /// Keep answering with the light model.
    Degrade,
    /// Pause VantiOS until next month.
    Pause,
}

/// A suggested question shown in an empty chat of an app (up to 4 per app).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSuggestedQuestion {
    pub app_slug: String,
    pub text: String,
}

/// `GET`/`PUT /api/v1/admin/vantios/settings` (Setup > VantiOS, `setup:manage`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSettingsDto {
    pub enabled: bool,
    pub display_name: String,
    pub suggested_questions: Vec<VantiosSuggestedQuestion>,
    pub light_model: String,
    pub standard_model: String,
    pub deep_model: String,
    /// Monthly budget in USD cents; `null` is no general cap. `PUT` requires the field.
    #[serde(default)]
    #[typeshare(serialized_as = "Option<i32>")]
    pub monthly_budget_cents: Option<i64>,
    /// Percent of the budget at which people with the usage permission are warned (1..=100).
    pub warn_at_percent: u8,
    pub on_limit: VantiosLimitAction,
    pub retention_days: u32,
    pub allow_attachments: bool,
    /// Largest attachment in MB (1..=100).
    pub max_attachment_mb: u32,
    pub allow_voice: bool,
    /// Longest voice note in seconds (1..=600).
    pub max_voice_seconds: u32,
    pub allow_user_history_delete: bool,
    pub redact_pii: bool,
    /// Optional monthly cap per person in USD cents (S15); `null` is no cap per person. When a
    /// person's own month reaches it, `on_limit` applies to that person only.
    #[serde(default)]
    pub user_monthly_cap_cents: Option<i32>,
}

/// `GET`/`PUT /api/v1/admin/vantios/models-settings` (Setup > VantiOS > Modelos, only with the
/// grant `tool.vantios-models:execute`): the two models in use (S26). The deep model is
/// kept in the database and neither read nor written here.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosModelsSettingsDto {
    /// Answers every turn.
    pub standard_model: String,
    /// Answers when the budget is reached and the policy is to degrade.
    pub light_model: String,
}

/// `GET`/`PUT`/`DELETE /api/v1/admin/vantios/apps/{app}/models` (Setup of Arconte and of Sellium,
/// only with the grant `tool.vantios-models:execute`, S13): the models VantiOS uses inside one app.
/// `custom` is false when the app has no choice of its own and the models of Consumo y topes
/// (`tenantStandardModel`, `tenantLightModel`) apply; `standardModel`/`lightModel` are always the
/// ones in effect. Writes take a [`VantiosModelsSettingsDto`].
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosAppModelsDto {
    /// `arconte` or `sellium`.
    pub app: String,
    pub custom: bool,
    pub standard_model: String,
    pub light_model: String,
    pub tenant_standard_model: String,
    pub tenant_light_model: String,
}

/// Where the model list came from.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosModelSource {
    /// OpenRouter's live catalogue (cached for 24 h).
    Openrouter,
    /// The built-in price table: OpenRouter has not answered with a usable list.
    Fallback,
}

/// One selectable model with its price. Money is integer micro-USD per one million tokens
/// (`100000` = US$ 0,10), never a float.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosModelDto {
    pub id: String,
    pub name: String,
    pub context_length: Option<u32>,
    #[typeshare(serialized_as = "i32")]
    pub input_micro_usd_per_mtok: i64,
    #[typeshare(serialized_as = "i32")]
    pub output_micro_usd_per_mtok: i64,
    /// Ready to show, e.g. `US$ 0,10`.
    pub input_price_display: String,
    pub output_price_display: String,
}

/// `GET /api/v1/admin/vantios/models`: the models VantiOS can use (those that call tools).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosModelCatalogDto {
    pub source: VantiosModelSource,
    /// RFC 3339: when the list was fetched (`fallback`: when it was built).
    pub fetched_at: String,
    pub models: Vec<VantiosModelDto>,
}

/// Risk class of a write action (S11): A reversible, B orders of Sellium, C export.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VantiosActionGroup {
    A,
    B,
    C,
}

/// A permission set that holds BOTH the action's grant and the screen capability.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosActionPermissionSet {
    pub key: String,
    pub label: String,
}

/// One write action of VantiOS, read-only information for Setup > VantiOS and the Permission sets
/// editor (`GET /api/v1/admin/vantios/actions`). Who may use it is decided in Permission sets
/// (S13): it needs its own grant AND the screen capability.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosActionDto {
    /// Tool name the model proposes (`arconte.approve_doc`).
    pub key: String,
    /// App slug it belongs to (`arconte`, `console`, `records`, `orders`).
    pub app: String,
    pub label: String,
    pub description: String,
    pub group: VantiosActionGroup,
    /// The grant that enables it, as `tool.<key>:execute` (`tool.vantios-orders-confirm:execute`).
    pub grant_key: String,
    /// The permission of the screen the person also needs, as `resource:action`.
    pub required_capability: String,
    /// Whether the action can be undone from the app.
    pub reversible: bool,
    pub risk_note: String,
    /// The sets that hold BOTH the grant and the capability (`setup:manage` counts as neither).
    pub permission_sets: Vec<VantiosActionPermissionSet>,
}

/// `draft` is editable; `published` is what the prompt uses; `archived` is history.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosProfileStatus {
    Draft,
    Published,
    Archived,
}

/// Tone of the answers (layer 2 of the prompt).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosTone {
    Cercano,
    Formal,
    Directo,
}

/// The editable text of one profile version (layer 2 of the prompt). Every text is up to 2000
/// characters and every app addendum up to 600; the sum of all of them up to 8000 is only a
/// warning at publication.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileContentDto {
    pub about: String,
    pub glossary: String,
    pub business_rules: String,
    pub tone: VantiosTone,
    pub tone_note: String,
    /// Per app slug (`arconte`, `sellium`), up to 600 characters each.
    #[typeshare(serialized_as = "HashMap<String, String>")]
    pub app_addenda: BTreeMap<String, String>,
    /// What changed, up to 500 characters (shown in the history).
    pub note: String,
}

/// One version of the client profile (layer 2 of the prompt).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileVersionDto {
    pub id: String,
    pub version: u32,
    pub status: VantiosProfileStatus,
    pub content: VantiosProfileContentDto,
    pub created_at: String,
    pub created_by: Option<String>,
    /// Name of the author (the email when the name is blank); `None` once the user is gone.
    pub created_by_name: Option<String>,
    pub published_at: Option<String>,
}

/// One fixed read-only layer of the VantiOS system prompt (core or app base), exposed in
/// `GET /api/v1/admin/vantios/profile` so administrators can audit the exact text sent to the model.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosCoreLayerDto {
    /// `nucleo`, `arconte`, `sellium`, or future app slugs.
    pub key: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub description: String,
    pub content: String,
    pub tokens_estimate: u32,
    /// `true` for the locked core; `false` for app bases (still read-only, extended via addenda).
    pub locked: bool,
}

/// `GET /api/v1/admin/vantios/profile`: what is live, the draft in progress and the core version.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileDto {
    pub published: Option<VantiosProfileVersionDto>,
    pub draft: Option<VantiosProfileVersionDto>,
    /// Version of the locked core (layer 1), which only a release changes.
    pub nucleo_version: String,
    /// Display name of the tenant the profile belongs to (for "para los usuarios de <tenant>").
    pub tenant_name: String,
    /// Read-only core and licensed app-base prompt layers sent to the model.
    #[serde(default)]
    pub core_layers: Vec<VantiosCoreLayerDto>,
}

/// One row of the version history (`GET .../versions`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileVersionSummaryDto {
    pub version: u32,
    pub status: VantiosProfileStatus,
    pub note: String,
    pub created_by: Option<String>,
    pub created_by_name: Option<String>,
    pub created_at: String,
    pub published_at: Option<String>,
}

/// What publishing answers.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosPublishResultDto {
    pub version: u32,
}

/// How a line changed between the published version and the draft.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosDiffKind {
    Same,
    Added,
    Removed,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosDiffLineDto {
    pub kind: VantiosDiffKind,
    pub text: String,
}

/// The line diff of one field (`about`, `glossary`, `businessRules`, `tone`, `toneNote` or
/// `addendum.<app slug>`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosFieldDiffDto {
    pub field: String,
    pub label: String,
    pub changed: bool,
    pub lines: Vec<VantiosDiffLineDto>,
}

/// `GET /api/v1/admin/vantios/draft/diff`: published (or nothing) against the draft.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileDiffDto {
    /// Version being compared against, `None` when nothing was published yet.
    pub published_version: Option<u32>,
    pub draft_version: u32,
    pub changed: bool,
    pub fields: Vec<VantiosFieldDiffDto>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VantiosReviewKind {
    /// A CUIT, email or phone number in the text.
    PersonalData,
    /// A phrase that tries to grant permissions or skip the confirmation.
    PermissionPhrase,
    /// Total length against the 8000 characters of the profile.
    Length,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosReviewSeverity {
    /// Nothing found for this check.
    Ok,
    Info,
    /// Shown before publishing; publishing is still allowed.
    Warning,
}

/// One line of "Revisión antes de publicar".
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosReviewCheckDto {
    pub kind: VantiosReviewKind,
    pub severity: VantiosReviewSeverity,
    /// The field the finding is in (same names as the diff), `None` for whole-profile checks.
    pub field: Option<String>,
    /// A short excerpt around the finding.
    pub excerpt: Option<String>,
    /// Spanish text for the person.
    pub message: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosReviewDto {
    pub checks: Vec<VantiosReviewCheckDto>,
    pub total_chars: u32,
    pub max_chars: u32,
    /// `true` when any check is a warning. Publishing is allowed either way.
    pub has_warnings: bool,
}

/// Body of `POST /api/v1/admin/vantios/playground` ("Probar borrador").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosPlaygroundRequest {
    pub text: String,
    /// Key of the permission set to answer as. The test never gets more than the caller has.
    pub as_permission_set: String,
    /// App whose base prompt to use (`arconte` or `sellium`); the tenant's default when absent.
    #[serde(default)]
    pub app: Option<String>,
}

/// Tokens of one layer of the prompt.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosPromptLayerDto {
    /// `nucleo`, `perfil`, `base_app` or `contexto`.
    pub layer: String,
    pub label: String,
    pub tokens_estimate: u32,
    pub cacheable: bool,
    /// Full system message text sent for this layer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

/// Payload of the `PROMPT_REPORT` event, the first one of a playground run ("Ver cómo se armó").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosPromptReportDto {
    /// Which profile was used: `draft`, `published` (there is no draft) or `none`.
    pub profile_source: String,
    pub nucleo_version: String,
    pub layers: Vec<VantiosPromptLayerDto>,
    pub total_tokens: u32,
    pub stable_tokens: u32,
    /// Permission set the run answers as.
    pub as_permission_set: String,
    /// The read tools offered: the caller's capabilities narrowed to that set's, never a write.
    pub tools: Vec<String>,
}

/// What one user spent this month.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageUserDto {
    pub user_id: String,
    pub name: String,
    #[typeshare(serialized_as = "i32")]
    pub tokens: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_cents: i64,
    /// Uses without a reported cost: they add nothing to the cost.
    pub unknown_cost_uses: u32,
    /// The per-person cap in force (cents); `null` when the tenant has none.
    pub cap_cents: Option<i32>,
    /// Whole percent of the cap spent (may pass 100); `null` without a cap.
    pub cap_percent: Option<u32>,
    /// The person reached the cap: `on_limit` applies to them.
    pub cap_reached: bool,
}

/// What one ledger source spent this month (`chat_web`, `playground`, ...).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageSourceDto {
    pub source: String,
    #[typeshare(serialized_as = "i32")]
    pub tokens: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_cents: i64,
}

/// What one Buenos Aires calendar day of the month spent (only days with usage are listed).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageDayDto {
    /// `YYYY-MM-DD`, the day in Buenos Aires.
    pub day: String,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_cents: i64,
}

/// What one model spent this month: the calls, the tokens and the cost of the ledger rows.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageModelDto {
    pub model: String,
    #[typeshare(serialized_as = "i32")]
    pub calls: i64,
    #[typeshare(serialized_as = "i32")]
    pub tokens_in: i64,
    #[typeshare(serialized_as = "i32")]
    pub tokens_out: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_cents: i64,
    /// Calls without a reported cost: they add nothing to the cost.
    pub unknown_cost_uses: u32,
}

/// What one app spent this month: the cost and the number of uses (ledger rows) it caused.
/// `app` is `null` for the rows that belong to no app (labelled «Sin app»).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageAppDto {
    pub app: Option<String>,
    pub label: String,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_cents: i64,
    #[typeshare(serialized_as = "i32")]
    pub uses: i64,
}

/// `GET /api/v1/admin/vantios/usage`: the month so far (Buenos Aires month, from the 1st at 00:00 local time), integer money only.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUsageDto {
    #[typeshare(serialized_as = "i32")]
    pub month_to_date_micro_usd: i64,
    /// `month_to_date_micro_usd` in cents, rounded to the nearest cent.
    #[typeshare(serialized_as = "i32")]
    pub month_to_date_cents: i64,
    /// `null` when there is no general cap.
    #[typeshare(serialized_as = "Option<i32>")]
    pub budget_cents: Option<i64>,
    /// Percent of the budget spent (whole number, may pass 100; 100 when the budget is 0 and
    /// something was spent; 0 without a budget).
    pub percent: u32,
    pub warn_at_percent: u8,
    pub over_warning: bool,
    /// The five people who spent the most.
    pub top_users: Vec<VantiosUsageUserDto>,
    /// The per-person cap in cents; `null` when there is none.
    pub user_cap_cents: Option<i32>,
    /// Every person with usage this month, biggest cost first, each with their cap status.
    pub users: Vec<VantiosUsageUserDto>,
    pub by_source: Vec<VantiosUsageSourceDto>,
    /// First day of the Buenos Aires month, `YYYY-MM-DD`.
    pub month_start: String,
    /// Today in Buenos Aires, `YYYY-MM-DD`.
    pub today: String,
    /// Days in the Buenos Aires month (28 to 31).
    pub days_in_month: u8,
    /// Spend per Buenos Aires day, oldest first; days without usage are not listed.
    pub by_day: Vec<VantiosUsageDayDto>,
    /// Spend per model, biggest cost first.
    pub by_model: Vec<VantiosUsageModelDto>,
    /// Spend per app (Arconte, Sellium, «Sin app»), biggest cost first; adds up to the total.
    pub by_app: Vec<VantiosUsageAppDto>,
    /// `null` without the grant `tool.vantios-conversations:execute`, or when this month nothing
    /// was spent in a stored conversation.
    pub cost_per_conversation: Option<VantiosConversationCostDto>,
}

/// What was spent this month in conversations that are still stored, divided by them. The
/// playground and any spend outside a conversation are not in it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationCostDto {
    pub conversations: u32,
    /// Per conversation, rounded.
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationDayDto {
    /// `YYYY-MM-DD` in Buenos Aires.
    pub day: String,
    pub conversations: u32,
}

/// Conversations in which someone wrote this Buenos Aires month, whenever they were started.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationMonthDto {
    pub month_start: String,
    pub today: String,
    pub days_in_month: u8,
    /// Each conversation once, however many days it was used.
    pub conversations: u32,
    /// Of those, with an answer marked bad.
    pub marked_down: u32,
    /// Of those, with a run that failed (not one the person cancelled).
    pub with_errors: u32,
    /// Days with someone writing, oldest first.
    pub by_day: Vec<VantiosConversationDayDto>,
}

/// `GET /api/v1/ai/threads`: the caller's history, newest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosThreadListDto {
    pub items: Vec<VantiosThreadDto>,
    /// Pass it as `?cursor=` for the next page; `None` on the last one.
    pub next_cursor: Option<String>,
    /// Whether the tenant lets people delete their whole history (`usersCanDeleteHistory`), so the
    /// panel can hide "Borrar mi historial" instead of offering a button that answers 403.
    pub can_delete_history: bool,
}

/// `PATCH /api/v1/ai/threads/:id`: the new name of the caller's own conversation (1 to 120
/// characters once trimmed).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosThreadRenameRequest {
    pub title: String,
}

/// `GET`/`PUT /api/v1/ai/prefs`: the caller's own panel preferences.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosUserPrefsDto {
    pub show_steps: bool,
    pub open_with_context: bool,
    pub enter_sends: bool,
    /// BCP 47 tag of the dictation language, e.g. `es-AR`.
    pub voice_language: String,
}

/// `GET /api/v1/ai/suggestions?app=<slug>`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSuggestionsDto {
    pub app: String,
    pub questions: Vec<String>,
    /// `true` when the tenant has none for this app and these are the built-in ones.
    pub is_default: bool,
}

// ---- Conversations for diagnosis (S27, S28, S30) -------------------------------------------

/// Why a person marked an answer as bad (the chips of «¿Qué estuvo mal?»). A fixed set.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VantiosFeedbackReason {
    NotUnderstood,
    WrongData,
    TooSlow,
    Other,
}

impl VantiosFeedbackReason {
    /// The value stored in `ai_message_feedback.reason`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotUnderstood => "not_understood",
            Self::WrongData => "wrong_data",
            Self::TooSlow => "too_slow",
            Self::Other => "other",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "not_understood" => Some(Self::NotUnderstood),
            "wrong_data" => Some(Self::WrongData),
            "too_slow" => Some(Self::TooSlow),
            "other" => Some(Self::Other),
            _ => None,
        }
    }

    /// The chip as the person reads it.
    pub fn label(self) -> &'static str {
        match self {
            Self::NotUnderstood => "No entendió la pregunta",
            Self::WrongData => "Datos incorrectos",
            Self::TooSlow => "Muy lento",
            Self::Other => "Otro",
        }
    }
}

/// Thumb up or down.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VantiosRating {
    Up,
    Down,
}

/// Body of `PUT /api/v1/ai/messages/:id/feedback`. `reason` and `comment` only go with a thumb
/// down; the comment has at most 500 characters.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosFeedbackRequest {
    pub rating: VantiosRating,
    #[serde(default)]
    pub reason: Option<VantiosFeedbackReason>,
    #[serde(default)]
    pub comment: Option<String>,
}

/// The mark of the author on one answer.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosFeedbackDto {
    pub message_id: String,
    pub rating: VantiosRating,
    pub reason: Option<VantiosFeedbackReason>,
    pub comment: Option<String>,
    pub updated_at: String,
}

/// One row of `GET /api/v1/admin/vantios/conversations`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationSummaryDto {
    pub id: String,
    pub person_id: String,
    pub person_name: String,
    pub title: Option<String>,
    /// `arconte`, `sellium`… the app the conversation was opened from, when known.
    pub app_slug: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub turns: u32,
    pub tool_calls: u32,
    #[typeshare(serialized_as = "i32")]
    pub tokens_in: i64,
    #[typeshare(serialized_as = "i32")]
    pub tokens_out: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    /// Average total time per answered turn, `null` when none finished.
    pub avg_latency_ms: Option<u32>,
    pub errors: u32,
    pub feedback_up: u32,
    pub feedback_down: u32,
}

/// Totals of everything the filters match (not only the page).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationTotalsDto {
    pub conversations: u32,
    pub with_errors: u32,
    pub marked_down: u32,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    pub avg_latency_ms: Option<u32>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationListDto {
    pub items: Vec<VantiosConversationSummaryDto>,
    pub totals: VantiosConversationTotalsDto,
    pub page: u32,
    pub page_size: u32,
}

/// `GET /api/v1/admin/vantios/conversations/month`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationMonthAnswerDto {
    /// `null` when nobody wrote this month.
    pub month: Option<VantiosConversationMonthDto>,
}

/// Where the person was when asking.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosTurnContextDto {
    pub app: Option<String>,
    pub tab: Option<String>,
    pub record: Option<String>,
}

/// One tool call of a turn with what it received and returned.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosTurnToolCallDto {
    pub call_id: String,
    pub tool: String,
    pub label: String,
    pub status: VantiosToolStatus,
    pub duration_ms: u32,
    pub summary: String,
    /// What the model asked for; `null` in turns that predate this record.
    pub arguments: Option<serde_json::Value>,
    /// What the tool gave back to the model (clipped); `null` in turns that predate this record.
    pub result: Option<String>,
    pub result_truncated: bool,
    /// The pending action this call proposed, when it did.
    pub pending_action_id: Option<String>,
}

/// A write the assistant proposed in the turn, with what the person decided.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosTurnActionDto {
    pub id: String,
    pub tool: String,
    pub title: String,
    pub summary: String,
    pub status: VantiosPendingStatus,
    pub proposed_at: String,
    pub decided_at: Option<String>,
    /// Milliseconds between the proposal and the decision.
    pub wait_ms: Option<u32>,
    /// The person who decided (always the owner of the conversation).
    pub decided_by: Option<String>,
    pub payload: serde_json::Value,
}

/// One question and everything that happened to answer it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationTurnDto {
    pub n: u32,
    pub asked_at: String,
    pub question_message_id: String,
    pub question: String,
    pub context: VantiosTurnContextDto,
    pub tool_calls: Vec<VantiosTurnToolCallDto>,
    pub answer_message_id: Option<String>,
    pub answer: Option<String>,
    /// The answer was cut (cancelled or interrupted).
    pub partial: bool,
    pub model: Option<String>,
    #[typeshare(serialized_as = "i32")]
    pub tokens_in: i64,
    #[typeshare(serialized_as = "i32")]
    pub tokens_out: i64,
    pub ttft_ms: Option<u32>,
    pub total_ms: Option<u32>,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub core_version: Option<String>,
    pub profile_version: Option<u32>,
    pub pending_action: Option<VantiosTurnActionDto>,
    pub feedback: Option<VantiosFeedbackDto>,
}

/// `GET /api/v1/admin/vantios/conversations/:id`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationDetailDto {
    pub id: String,
    pub person_id: String,
    pub person_name: String,
    pub person_role: Option<String>,
    pub title: Option<String>,
    pub app_slug: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// When the retention job will delete it (last activity + the client's retention days).
    pub deletes_at: String,
    pub totals: VantiosConversationTotalsDetailDto,
    pub turns: Vec<VantiosConversationTurnDto>,
}

/// Totals of one conversation (the strip over the detail).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosConversationTotalsDetailDto {
    #[typeshare(serialized_as = "i32")]
    pub tokens_in: i64,
    #[typeshare(serialized_as = "i32")]
    pub tokens_out: i64,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    #[typeshare(serialized_as = "i32")]
    pub total_ms: i64,
    pub errors: u32,
    pub feedback_up: u32,
    pub feedback_down: u32,
}

/// Deterministic caveat returned by the backend when a visual report or analysis rests on a small
/// document sample (`document_count < recommended_min_documents`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSampleWarningDto {
    pub low_sample: bool,
    pub document_count: i32,
    pub recommended_min_documents: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_period: Option<String>,
    pub message: String,
}

/// Single metric tile displayed at the top of a visual report.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualKpiDto {
    pub label: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Semantic tone: `"ok"` or `"warn"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<String>,
}

/// One numeric series rendered by ECharts (`values` are exact decimal strings).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualSeriesDto {
    pub name: String,
    /// `"bar"` or `"line"`.
    pub kind: String,
    pub labels: Vec<String>,
    pub values: Vec<String>,
}

/// One grouped row in the visual report breakdown chart and table.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualBreakdownRowDto {
    pub name: String,
    pub count: i32,
    pub share_percent: String,
    pub average: String,
    pub total: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity: Option<String>,
}

/// Parameterized declarative query executed by the backend (0 LLM math) to build or refresh a
/// visual report.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualQuerySpecDto {
    /// `"arconte"` or `"sellium"`.
    pub source: String,
    pub group_by: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub months: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supplier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<i32>,
}

/// Complete declarative visual statistics report rendered with Apache ECharts.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualReportDto {
    pub id: String,
    pub app_slug: String,
    pub title: String,
    pub period_label: String,
    pub currency: String,
    pub document_count: i32,
    pub chart_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_warning: Option<VantiosSampleWarningDto>,
    pub kpis: Vec<VantiosVisualKpiDto>,
    pub primary_series: Vec<VantiosVisualSeriesDto>,
    pub breakdown_label: String,
    pub breakdown: Vec<VantiosVisualBreakdownRowDto>,
    pub refresh_query: VantiosVisualQuerySpecDto,
    pub generated_at: String,
}

/// Extensible saved artifact discriminator (`ai_saved_artifacts.kind`).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VantiosSavedArtifactKind {
    VisualReport,
    Canvas,
}

/// One item in the user's saved library (`GET /api/v1/ai/saved`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSavedArtifactDto {
    pub id: String,
    pub kind: VantiosSavedArtifactKind,
    pub app_slug: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_report: Option<VantiosVisualReportDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refreshed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Body of `POST /api/v1/ai/saved`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSaveArtifactRequest {
    pub kind: VantiosSavedArtifactKind,
    pub app_slug: String,
    pub title: String,
    #[serde(default)]
    pub visual_report: Option<VantiosVisualReportDto>,
    #[serde(default)]
    pub canvas_excerpt: Option<String>,
    #[serde(default)]
    pub source_thread_id: Option<String>,
    #[serde(default)]
    pub source_message_id: Option<String>,
}

/// Optional overrides for `POST /api/v1/ai/saved/:id/refresh`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosRefreshArtifactRequest {
    #[serde(default)]
    pub days: Option<i32>,
    #[serde(default)]
    pub months: Option<i32>,
    #[serde(default)]
    pub group_by: Option<String>,
}

/// Body of `POST /api/v1/ai/visual-stats/query` for switching periods inside an open report.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosVisualStatsQueryRequest {
    pub query: VantiosVisualQuerySpecDto,
    #[serde(default)]
    pub title: Option<String>,
}

/// List response for `GET /api/v1/ai/saved`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosSavedArtifactListDto {
    pub items: Vec<VantiosSavedArtifactDto>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn wire(event: &VantiosEvent) -> serde_json::Value {
        let value = serde_json::to_value(event).unwrap();
        let back: VantiosEvent = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(&back, event, "round trip");
        value
    }

    #[test]
    fn each_sse_event_has_the_name_and_payload_the_client_reads() {
        assert_eq!(
            wire(&VantiosEvent::ToolCallStart {
                call_id: "tc_01".into(),
                tool: "records.list".into(),
                label: "Leyendo".into()
            }),
            json!({"event":"TOOL_CALL_START","data":{"call_id":"tc_01","tool":"records.list","label":"Leyendo"}})
        );
        assert_eq!(
            wire(&VantiosEvent::ToolCallResult {
                call_id: "tc_01".into(),
                status: VantiosToolStatus::Ok,
                duration_ms: 12,
                summary: "listo".into()
            }),
            json!({"event":"TOOL_CALL_RESULT","data":{"call_id":"tc_01","status":"ok","duration_ms":12,"summary":"listo"}})
        );
        assert_eq!(
            wire(&VantiosEvent::TextMessageDelta {
                message_id: "m1".into(),
                delta: "Hola".into()
            }),
            json!({"event":"TEXT_MESSAGE_DELTA","data":{"message_id":"m1","delta":"Hola"}})
        );
        assert_eq!(
            wire(&VantiosEvent::ActionConfirmRequired {
                pending_action_id: "p1".into(),
                tool: "records.update".into(),
                title: "Cambiar".into(),
                summary: "Cambia X".into(),
                card: None,
            }),
            json!({"event":"ACTION_CONFIRM_REQUIRED","data":{"pending_action_id":"p1","tool":"records.update","title":"Cambiar","summary":"Cambia X"}})
        );
        assert_eq!(
            wire(&VantiosEvent::VisualReport {
                report: Box::new(VantiosVisualReportDto {
                    id: "vr-1".into(),
                    app_slug: "arconte".into(),
                    title: "Compras por mes".into(),
                    period_label: "Últimos 90 días".into(),
                    currency: "ARS".into(),
                    document_count: 4,
                    chart_type: "bar_line".into(),
                    view_mode: Some("full_report".into()),
                    sample_warning: Some(VantiosSampleWarningDto {
                        low_sample: true,
                        document_count: 4,
                        recommended_min_documents: 15,
                        suggested_period: Some("365d".into()),
                        message: "Muestra chica".into(),
                    }),
                    kpis: vec![],
                    primary_series: vec![],
                    breakdown_label: "Proveedor".into(),
                    breakdown: vec![],
                    refresh_query: VantiosVisualQuerySpecDto {
                        source: "arconte".into(),
                        group_by: "supplier".into(),
                        days: Some(90),
                        months: None,
                        from: None,
                        to: None,
                        status: None,
                        supplier: None,
                        currency: None,
                        chart_type: Some("bar_line".into()),
                        view_mode: Some("full_report".into()),
                        limit: Some(20),
                    },
                    generated_at: "2026-12-16T10:00:00+00:00".into(),
                })
            })["event"],
            "VISUAL_REPORT"
        );
        assert_eq!(
            wire(&VantiosEvent::RunFinished {
                message_id: "m1".into(),
                model: "google/gemini-2.5-flash".into(),
                latency_ms: 20,
                ttft_ms: Some(7)
            }),
            json!({"event":"RUN_FINISHED","data":{"message_id":"m1","model":"google/gemini-2.5-flash","latency_ms":20,"ttft_ms":7}})
        );
        assert_eq!(
            wire(&VantiosEvent::RunFinished {
                message_id: "m1".into(),
                model: "x".into(),
                latency_ms: 20,
                ttft_ms: None
            }),
            json!({"event":"RUN_FINISHED","data":{"message_id":"m1","model":"x","latency_ms":20}})
        );
        assert_eq!(
            wire(&VantiosEvent::RunError {
                code: "RATE_LIMITED".into(),
                message: "Probá de nuevo".into(),
                retryable: true
            }),
            json!({"event":"RUN_ERROR","data":{"code":"RATE_LIMITED","message":"Probá de nuevo","retryable":true}})
        );
    }

    #[test]
    fn an_unknown_event_name_is_rejected() {
        let bad = json!({"event":"TOOL_CALL_END","data":{}});
        assert!(serde_json::from_value::<VantiosEvent>(bad).is_err());
    }

    #[test]
    fn rest_dtos_are_camel_case_and_money_stays_integer_cents() {
        let message = VantiosMessageDto {
            id: "m".into(),
            role: VantiosRole::Assistant,
            content: "hola".into(),
            tool_trace: vec![],
            created_at: "2026-12-11T10:00:00+00:00".into(),
            feedback: None,
            attachments: None,
            voice_seconds: None,
            visual_reports: None,
        };
        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            json!({"id":"m","role":"assistant","content":"hola","toolTrace":[],"createdAt":"2026-12-11T10:00:00+00:00"})
        );
        let request: VantiosRunRequest = serde_json::from_value(
            json!({"text":"hola","context":{"app":"arconte","tab":"docs","componentKey":"K","recordId":"r"}}),
        )
        .unwrap();
        let ctx = request.context.unwrap();
        assert_eq!(ctx.component_key.as_deref(), Some("K"));
        assert_eq!(ctx.record_id.as_deref(), Some("r"));
        let with_files: VantiosRunRequest =
            serde_json::from_value(json!({"text":"hola","attachmentIds":["a","b"]})).unwrap();
        assert_eq!(
            with_files.attachment_ids.as_deref().map(<[String]>::len),
            Some(2)
        );
        assert!(request.attachment_ids.is_none(), "absent means no files");
        let attachment = VantiosAttachmentDto {
            id: "a".into(),
            name: "foto.png".into(),
            kind: "image".into(),
            content_type: "image/png".into(),
            size_bytes: 12,
        };
        assert_eq!(
            serde_json::to_value(&attachment).unwrap(),
            json!({"id":"a","name":"foto.png","kind":"image","contentType":"image/png","sizeBytes":12})
        );
        let with_attachment = VantiosMessageDto {
            attachments: Some(vec![attachment]),
            ..message.clone()
        };
        assert_eq!(
            serde_json::to_value(&with_attachment).unwrap()["attachments"][0]["name"],
            "foto.png"
        );
        let config = VantiosAttachmentConfigDto {
            enabled: true,
            max_mb: 10,
            max_files: 5,
            accept: vec!["image/png".into()],
        };
        assert_eq!(
            serde_json::to_value(&config).unwrap(),
            json!({"enabled":true,"maxMb":10,"maxFiles":5,"accept":["image/png"]})
        );
        let note: VantiosRunRequest =
            serde_json::from_value(json!({"text":"hola","voiceSeconds":12})).unwrap();
        assert_eq!(note.voice_seconds, Some(12));
        assert!(request.voice_seconds.is_none(), "absent means typed");
        let voiced = VantiosMessageDto {
            voice_seconds: Some(12),
            ..message.clone()
        };
        assert_eq!(serde_json::to_value(&voiced).unwrap()["voiceSeconds"], 12);
        assert_eq!(
            serde_json::to_value(VantiosVoiceConfigDto {
                enabled: true,
                max_seconds: 90,
                accept: vec!["audio/webm".into()],
            })
            .unwrap(),
            json!({"enabled":true,"maxSeconds":90,"accept":["audio/webm"]})
        );
        let no_context: VantiosRunRequest =
            serde_json::from_value(json!({"text":"hola","context":null})).unwrap();
        assert!(no_context.context.is_none());
        let settings: VantiosSettingsDto = serde_json::from_value(json!({
            "enabled":true,"displayName":"VantiOS","suggestedQuestions":[],
            "lightModel":"a","standardModel":"b","deepModel":"c",
            "monthlyBudgetCents":15000,"warnAtPercent":80,"onLimit":"degrade",
            "retentionDays":90,"allowAttachments":false,"maxAttachmentMb":10,
            "allowVoice":false,"maxVoiceSeconds":90,
            "allowUserHistoryDelete":true,"redactPii":true
        }))
        .unwrap();
        assert_eq!(settings.monthly_budget_cents, Some(15000));
        assert!(
            serde_json::from_value::<VantiosSettingsDto>(json!({"monthlyBudgetCents": 150.5}))
                .is_err()
        );
    }

    #[test]
    fn the_models_grant_is_a_normal_tool_grant_that_setup_managers_get() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        assert_eq!(TOOL_MODELS, "vantios-models");
        assert!(is_valid_resource_key(ResourceType::Tool, TOOL_MODELS));
        let grant = parse_permission("tool.vantios-models:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_MODELS);
        assert!(VANTIOS_TOOLS.contains(&TOOL_MODELS));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_MODELS));
        let dto: VantiosModelsSettingsDto =
            serde_json::from_value(json!({"standardModel":"a","lightModel":"b"})).unwrap();
        assert_eq!(
            (dto.standard_model.as_str(), dto.light_model.as_str()),
            ("a", "b")
        );
    }

    #[test]
    fn every_action_grant_is_a_valid_distinct_tool_key_outside_the_setup_manager_list() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        let mut seen = std::collections::BTreeSet::new();
        for key in VANTIOS_ACTION_TOOLS {
            assert!(is_valid_resource_key(ResourceType::Tool, key), "{key}");
            assert!(key.starts_with("vantios-"), "{key}");
            assert!(seen.insert(key), "{key} repeated");
            assert!(
                !VANTIOS_TOOLS.contains(&key),
                "{key}: setup managers get VANTIOS_TOOLS, never an action"
            );
            let grant = parse_permission(&format!("tool.{key}:execute")).expect(key);
            assert_eq!(grant.resource_key, key);
        }
        assert_eq!(seen.len(), 21);
    }

    #[test]
    fn the_conversations_grant_is_a_normal_tool_grant_that_setup_managers_get() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        assert_eq!(TOOL_CONVERSATIONS, "vantios-conversations");
        assert!(is_valid_resource_key(
            ResourceType::Tool,
            TOOL_CONVERSATIONS
        ));
        let grant = parse_permission("tool.vantios-conversations:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_CONVERSATIONS);
        assert!(VANTIOS_TOOLS.contains(&TOOL_CONVERSATIONS));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_CONVERSATIONS));
    }

    #[test]
    fn the_read_grants_are_normal_tool_grants_one_per_app() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        let read = [
            (TOOL_ARCONTE_READ, "vantios-arconte-read"),
            (TOOL_SELLIUM_READ, "vantios-sellium-read"),
            (TOOL_CONSOLE_READ, "vantios-console-read"),
            (TOOL_RECORDS_READ, "vantios-records-read"),
        ];
        for (key, expected) in read {
            assert_eq!(key, expected);
            assert!(is_valid_resource_key(ResourceType::Tool, key));
            let grant = parse_permission(&format!("tool.{key}:execute")).unwrap();
            assert_eq!(grant.resource_key, key);
            assert!(VANTIOS_TOOLS.contains(&key), "{key}: setup managers get it");
            assert!(
                !VANTIOS_ACTION_TOOLS.contains(&key),
                "{key}: not a write action"
            );
        }
        assert_eq!(VANTIOS_TOOLS.len(), 13);
    }

    #[test]
    fn the_users_read_grant_is_a_normal_tool_grant() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        assert_eq!(TOOL_USERS_READ, "vantios-users-read");
        assert!(is_valid_resource_key(ResourceType::Tool, TOOL_USERS_READ));
        let grant = parse_permission("tool.vantios-users-read:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_USERS_READ);
        assert!(VANTIOS_TOOLS.contains(&TOOL_USERS_READ));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_USERS_READ));
    }

    #[test]
    fn the_visual_stats_grant_is_a_normal_tool_grant() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        assert_eq!(TOOL_VISUAL_STATS, "vantios-visual-stats");
        assert!(is_valid_resource_key(ResourceType::Tool, TOOL_VISUAL_STATS));
        let grant = parse_permission("tool.vantios-visual-stats:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_VISUAL_STATS);
        assert!(VANTIOS_TOOLS.contains(&TOOL_VISUAL_STATS));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_VISUAL_STATS));
    }

    #[test]
    fn the_knowledge_grant_is_a_normal_tool_grant() {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        assert_eq!(TOOL_KNOWLEDGE, "vantios-knowledge");
        assert!(is_valid_resource_key(ResourceType::Tool, TOOL_KNOWLEDGE));
        let grant = parse_permission("tool.vantios-knowledge:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_KNOWLEDGE);
        assert!(VANTIOS_TOOLS.contains(&TOOL_KNOWLEDGE));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_KNOWLEDGE));
    }

    #[test]
    fn feedback_reasons_are_a_closed_set_with_stable_stored_values() {
        for (raw, reason) in [
            ("not_understood", VantiosFeedbackReason::NotUnderstood),
            ("wrong_data", VantiosFeedbackReason::WrongData),
            ("too_slow", VantiosFeedbackReason::TooSlow),
            ("other", VantiosFeedbackReason::Other),
        ] {
            assert_eq!(VantiosFeedbackReason::parse(raw), Some(reason));
            assert_eq!(reason.as_str(), raw);
            let wire: VantiosFeedbackRequest =
                serde_json::from_value(json!({"rating":"down","reason":raw})).unwrap();
            assert_eq!(wire.reason, Some(reason));
        }
        assert_eq!(VantiosFeedbackReason::parse("slow"), None);
        assert!(
            serde_json::from_value::<VantiosFeedbackRequest>(
                json!({"rating":"down","reason":"slow"})
            )
            .is_err()
        );
        assert!(serde_json::from_value::<VantiosFeedbackRequest>(json!({"rating":"meh"})).is_err());
    }
}
