//! Assistant runtime DTOs (T43, S2, S31, ADR-0001 D61) at the legacy paths
//! `/api/assistant-runtime-configs*`. Member names and enum values are the TS ones
//! (`braviktools-back/src/modules/assistant-runtime/assistant-runtime.schema.ts`); enum-like
//! members are text validated against the lists below (they are closed sets, `regionalStyle` and
//! the prompt fragments are free text).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

pub const LANGUAGES: [&str; 6] = ["es-AR", "es-ES", "es-MX", "es-CL", "pt-BR", "en-US"];
pub const FORMALITIES: [&str; 4] = ["casual", "cercano-profesional", "profesional", "técnico"];
pub const VERBOSITIES: [&str; 3] = ["muy breve", "breve", "explicativa"];
pub const TECHNICAL_LEVELS: [&str; 3] = ["básico", "intermedio", "especialista"];
pub const EMOJI_POLICIES: [&str; 3] = ["sin emojis", "emojis mínimos", "emojis moderados"];
pub const BASE_STYLES: [&str; 6] = [
    "eficiente",
    "profesional",
    "amigable",
    "franco",
    "extravagante",
    "cínico",
];
pub const TRAIT_LEVELS: [&str; 3] = ["más", "predeterminado", "menos"];
pub const ASK_NAME_POLICIES: [&str; 3] = ["never", "once_if_unknown", "always"];
pub const STATUSES: [&str; 3] = ["draft", "published", "archived"];

pub const MAX_BOT_ID_CHARS: usize = 100;
pub const MAX_NAME_CHARS: usize = 100;
pub const MAX_ROLE_CHARS: usize = 200;
pub const MAX_REGIONAL_STYLE_CHARS: usize = 400;
pub const MAX_CTA_CHARS: usize = 500;
pub const MAX_TEMPLATE_CHARS: usize = 20_000;
pub const MAX_FRAGMENT_CHARS: usize = 2_000;
pub const MAX_MESSAGE_CHARS: usize = 8_000;
/// A published prompt shorter than this is refused (TS REQ-ARC-022).
pub const MIN_PUBLISHED_PROMPT_CHARS: usize = 200;

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantIdentity {
    pub name: String,
    pub role: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantCommunication {
    pub language: String,
    pub formality: String,
    #[serde(rename = "regionalStyle")]
    pub regional_style: String,
    pub verbosity: String,
    #[serde(rename = "technicalLevel")]
    pub technical_level: String,
    #[serde(rename = "emojiPolicy")]
    pub emoji_policy: String,
    #[serde(rename = "baseStyle", default, skip_serializing_if = "Option::is_none")]
    pub base_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warmth: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enthusiasm: Option<String>,
    #[serde(
        rename = "listsAndHeadings",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub lists_and_headings: Option<String>,
    #[serde(
        rename = "emojiLevel",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub emoji_level: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantConversation {
    #[serde(rename = "askNamePolicy")]
    pub ask_name_policy: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantCommercial {
    #[serde(rename = "primaryCta")]
    pub primary_cta: String,
}

/// Setup override of the personality fragments of each base style.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BaseStylePrompts {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eficiente: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profesional: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amigable: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub franco: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extravagante: Option<String>,
    #[serde(rename = "cínico", default, skip_serializing_if = "Option::is_none")]
    pub cinico: Option<String>,
}

/// Setup override of one trait's fragments (`más` / `menos`).
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TraitPrompts {
    #[serde(rename = "más", default, skip_serializing_if = "Option::is_none")]
    pub mas: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub menos: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptLibrary {
    #[serde(
        rename = "baseStyles",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub base_styles: Option<BaseStylePrompts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warmth: Option<TraitPrompts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enthusiasm: Option<TraitPrompts>,
    #[serde(
        rename = "listsAndHeadings",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub lists_and_headings: Option<TraitPrompts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emoji: Option<TraitPrompts>,
}

/// The closed shape an operator edits (TS `assistantConfigSchema`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssistantConfig {
    pub identity: AssistantIdentity,
    pub communication: AssistantCommunication,
    pub conversation: AssistantConversation,
    pub commercial: AssistantCommercial,
    #[serde(
        rename = "promptLibrary",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub prompt_library: Option<PromptLibrary>,
}

/// One stored version of a bot's configuration. `tenantId` is the tenant's slug.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantRuntimeConfigDto {
    pub id: String,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "botId")]
    pub bot_id: String,
    /// `draft`, `published` or `archived`.
    pub status: String,
    pub version: i32,
    #[serde(rename = "templateMarkdown")]
    pub template_markdown: String,
    #[serde(rename = "assistantConfig")]
    pub assistant_config: AssistantConfig,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "publishedAt")]
    pub published_at: Option<String>,
    #[serde(rename = "createdBy")]
    pub created_by: Option<String>,
    #[serde(rename = "updatedBy")]
    pub updated_by: Option<String>,
    #[serde(rename = "approvedBy")]
    pub approved_by: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantRuntimeConfigListDto {
    pub items: Vec<AssistantRuntimeConfigDto>,
    pub count: i32,
}

/// Body of `POST /api/assistant-runtime-configs`. `tenantId` is accepted and ignored (the tenant
/// is the Host's); an empty `templateMarkdown` is generated from the configuration.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct CreateAssistantConfigRequest {
    #[serde(rename = "tenantId")]
    pub tenant_id: Option<String>,
    #[serde(rename = "botId")]
    pub bot_id: String,
    #[serde(rename = "templateMarkdown")]
    pub template_markdown: Option<String>,
    #[serde(rename = "assistantConfig")]
    pub assistant_config: AssistantConfig,
}

/// Body of `PATCH /api/assistant-runtime-configs/{id}`: at least one member.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct UpdateAssistantConfigRequest {
    #[serde(rename = "templateMarkdown")]
    pub template_markdown: Option<String>,
    #[serde(rename = "assistantConfig")]
    pub assistant_config: Option<AssistantConfig>,
}

/// Body of `POST .../{id}/chat-test` and `.../chat-test-real`.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct AssistantChatTestRequest {
    /// Placeholder values: `displayName`, `channel`, `pageType`, `pageUrl`, `currentProductName`.
    pub session: Value,
    pub message: String,
    pub model: Option<String>,
}

/// Body of `POST /api/assistant-runtime-configs/published/personality`.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct ApplyPersonalityRequest {
    #[serde(rename = "assistantConfig")]
    pub assistant_config: AssistantConfig,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantPreviewDto {
    #[serde(rename = "renderedPrompt")]
    pub rendered_prompt: String,
    #[serde(rename = "unrenderedPlaceholders")]
    pub unrendered_placeholders: Vec<String>,
    #[serde(rename = "charCount")]
    pub char_count: i32,
    #[serde(rename = "versionOfTemplate")]
    pub version_of_template: i32,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantChatMessageDto {
    pub role: String,
    pub content: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantChatTestDto {
    #[serde(rename = "responseText")]
    pub response_text: String,
    pub messages: Vec<AssistantChatMessageDto>,
    pub model: Option<String>,
    #[serde(rename = "renderedSystemPrompt")]
    pub rendered_system_prompt: String,
}

/// `chat-test-real`: the same plus the synthetic session id (`arc-test-<id>-<uuid>`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantChatTestRealDto {
    #[serde(rename = "responseText")]
    pub response_text: String,
    pub messages: Vec<AssistantChatMessageDto>,
    pub model: Option<String>,
    #[serde(rename = "renderedSystemPrompt")]
    pub rendered_system_prompt: String,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    /// Always `published`.
    #[serde(rename = "usedConfig")]
    pub used_config: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantPublishDto {
    #[serde(rename = "configId")]
    pub config_id: String,
    #[serde(rename = "previousPublishedId")]
    pub previous_published_id: Option<String>,
    /// Always `published`.
    pub status: String,
}

/// What n8n reads: `GET /api/assistant-runtime-configs/{botId}/published`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssistantPublishedDto {
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "botId")]
    pub bot_id: String,
    /// Always `published`.
    pub status: String,
    pub version: i32,
    #[serde(rename = "templateMarkdown")]
    pub template_markdown: String,
    #[serde(rename = "assistantConfig")]
    pub assistant_config: AssistantConfig,
    #[serde(rename = "systemPrompt")]
    pub system_prompt: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "publishedAt")]
    pub published_at: String,
}

// ---- Who the assistant is in the company (`.../chat-assistant`) -------------------------------

/// A person the assistant may act as.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatAssistantPersonOptionDto {
    pub id: String,
    pub name: String,
}

/// The chosen person, with what they can load today.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatAssistantPersonDto {
    pub id: String,
    pub name: String,
    pub active: bool,
    #[serde(rename = "canCreateCustomers")]
    pub can_create_customers: bool,
    #[serde(rename = "canCreateOrders")]
    pub can_create_orders: bool,
}

/// A published assistant of the company.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatAssistantBotDto {
    #[serde(rename = "botId")]
    pub bot_id: String,
    pub name: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatAssistantDto {
    /// Nobody chosen when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person: Option<ChatAssistantPersonDto>,
    /// The assistant chosen, if any.
    #[serde(rename = "botId", skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    /// The one that attends: the chosen one while it stays published, else the latest published.
    #[serde(rename = "attendingBotId", skip_serializing_if = "Option::is_none")]
    pub attending_bot_id: Option<String>,
    pub people: Vec<ChatAssistantPersonOptionDto>,
    pub bots: Vec<ChatAssistantBotDto>,
}

/// `PUT .../chat-assistant`: both members replace what was saved; `null` or absent means none.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateChatAssistantRequest {
    #[serde(rename = "userId")]
    pub user_id: Option<String>,
    #[serde(rename = "botId")]
    pub bot_id: Option<String>,
}
