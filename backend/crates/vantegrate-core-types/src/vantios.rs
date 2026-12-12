//! VantiOS contract (S8): threads, messages, run requests, SSE events, pending actions, tenant
//! settings and client-profile versions, for `/api/v1/ai/*` and the Setup screens.
//!
//! Casing: REST DTOs are `camelCase` like the rest of this crate. SSE event payloads keep the
//! `snake_case` field names of the plan (`call_id`, `message_id`, `duration_ms`) because the
//! stored `ai_run_events.payload` rows and the chat client already use them. Timestamps are
//! RFC 3339 strings, ids are UUID strings, money is integer cents (never a float).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// Tool keys of VantiOS, granted as `tool.<key>:execute` (a tool has one action, so "use" and
/// "see consumption" are execute grants of their own tool, like the chat console tools).
/// `vantios` opens and uses the chat at all; it gates every `/api/v1/ai/*` route.
pub const TOOL_VANTIOS: &str = "vantios";
/// Attach files to a message (declared now, its endpoints come in a later phase).
pub const TOOL_ATTACHMENTS: &str = "vantios-attachments";
/// Dictate by voice (declared now, its endpoints come in a later phase).
pub const TOOL_VOICE: &str = "vantios-voice";
/// See the consumption (usage and cost) of VantiOS.
pub const TOOL_USAGE: &str = "vantios-usage";
pub const VANTIOS_TOOLS: [&str; 4] = [TOOL_VANTIOS, TOOL_ATTACHMENTS, TOOL_VOICE, TOOL_USAGE];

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
    /// Monthly budget in USD cents.
    #[typeshare(serialized_as = "i32")]
    pub monthly_budget_cents: i64,
    /// Percent of the budget at which people with the usage permission are warned (1..=100).
    pub warn_at_percent: u8,
    pub on_limit: VantiosLimitAction,
    pub retention_days: u32,
    pub allow_attachments: bool,
    pub allow_voice: bool,
    pub allow_user_history_delete: bool,
    pub redact_pii: bool,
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

/// One version of the client profile (layer 2 of the prompt).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VantiosProfileVersionDto {
    pub id: String,
    pub version: u32,
    pub status: VantiosProfileStatus,
    pub content: String,
    pub created_at: String,
    pub created_by: Option<String>,
    pub published_at: Option<String>,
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
                summary: "Cambia X".into()
            }),
            json!({"event":"ACTION_CONFIRM_REQUIRED","data":{"pending_action_id":"p1","tool":"records.update","title":"Cambiar","summary":"Cambia X"}})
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
        let no_context: VantiosRunRequest =
            serde_json::from_value(json!({"text":"hola","context":null})).unwrap();
        assert!(no_context.context.is_none());
        let settings: VantiosSettingsDto = serde_json::from_value(json!({
            "enabled":true,"displayName":"VantiOS","suggestedQuestions":[],
            "lightModel":"a","standardModel":"b","deepModel":"c",
            "monthlyBudgetCents":15000,"warnAtPercent":80,"onLimit":"degrade",
            "retentionDays":90,"allowAttachments":false,"allowVoice":false,
            "allowUserHistoryDelete":true,"redactPii":true
        }))
        .unwrap();
        assert_eq!(settings.monthly_budget_cents, 15000);
        assert!(
            serde_json::from_value::<VantiosSettingsDto>(json!({"monthlyBudgetCents": 150.5}))
                .is_err()
        );
    }
}
