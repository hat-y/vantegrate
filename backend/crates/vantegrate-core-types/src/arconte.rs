//! Arconte DTOs (`/api/v1/arconte`, T39, ADR-0001 D45). Member names are the TS ones
//! (`braviktools-back/src/modules/arconte/arconte.schema.ts`): Spanish snake_case inside a
//! per-model result (`procesamiento`), camelCase in the history. Costs are decimal strings
//! (AGENTS.md rule 4: never a float), TS sent a JSON number for the process response and a string
//! for the history (`costUsd`).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

/// Most models one run may fan out to (`arconte.schema.ts:18`).
pub const MAX_MODELS: usize = 4;
/// Longest model id (`varchar(200)`, `schema.stage2.ts:358`).
pub const MAX_MODEL_CHARS: usize = 200;
/// `POST /process` body limit, route-scoped (`arconte.routes.ts:8,51`): 16 MiB.
pub const PROCESS_BODY_LIMIT: usize = 16 * 1024 * 1024;

/// Body of `POST /api/v1/arconte/process`. The server also accepts the legacy wrapper
/// `{ file: { base64, type } }` (`arconte.routes.ts:56-61`); this is the canonical flat shape.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct ArconteProcessRequest {
    /// Base64-encoded document (not decoded or inspected by the API).
    pub base64: String,
    /// MIME type of the document.
    pub mime: String,
    /// 1..4 model ids, one extraction each.
    pub models: Vec<String>,
    /// Optional full prompt; blank = the n8n workflow's own default.
    pub prompt: Option<String>,
    /// Optional description of the expected `documento` shape (used when `prompt` is blank).
    #[serde(rename = "schemaHint")]
    pub schema_hint: Option<String>,
}

/// Processing metadata of one model (`ProcessingInfoSchema`). Costs are decimal strings with 8
/// fractional digits; unknown values are `null`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteProcessing {
    pub modelo: String,
    pub tipo_archivo: String,
    pub tokens_entrada: Option<i32>,
    pub tokens_salida: Option<i32>,
    pub costo_usd: Option<String>,
    pub costo_por_1000_docs_usd: Option<String>,
    pub latencia_ms: Option<i32>,
}

/// One model's outcome. `ok = true`: `documento` is set and `error` is `null`; `ok = false`:
/// `documento` is `null` and `error` holds the message. A failed model never fails the run.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteResult {
    pub ok: bool,
    pub modelo: String,
    pub documento: Option<Value>,
    pub error: Option<String>,
    #[serde(rename = "isError")]
    pub is_error: bool,
    pub procesamiento: ArconteProcessing,
}

/// Response of `POST /api/v1/arconte/process`: `results` has one entry per requested model, in
/// request order.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteProcessResponse {
    pub ok: bool,
    #[serde(rename = "runId")]
    pub run_id: String,
    pub results: Vec<ArconteResult>,
}

/// One row of the run history (`RunListItemSchema`). `id` and `runId` are the same UUID (TS had a
/// bigserial `id` besides the `ar_` run id).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteRunListItem {
    pub id: String,
    #[serde(rename = "runId")]
    pub run_id: String,
    /// ISO-8601 UTC with milliseconds.
    #[serde(rename = "runTs")]
    pub run_ts: String,
    pub models: Vec<String>,
    #[serde(rename = "createdBy")]
    pub created_by: String,
}

/// `{ "runs": [...] }` of `GET /api/v1/arconte/runs`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteRunsResponse {
    pub runs: Vec<ArconteRunListItem>,
}

/// A stored per-model result (`RunResultRowSchema`, plus `error`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteRunResultRow {
    #[serde(rename = "resultId")]
    pub result_id: String,
    pub model: String,
    /// The extracted document; `null` for a failed model.
    pub response: Option<Value>,
    /// The failure message of a failed model (new: TS kept it in `response`, then hid it).
    pub error: Option<String>,
    #[serde(rename = "latencyMs")]
    pub latency_ms: Option<i32>,
    #[serde(rename = "promptTokens")]
    pub prompt_tokens: Option<i32>,
    #[serde(rename = "completionTokens")]
    pub completion_tokens: Option<i32>,
    /// Decimal string with 8 fractional digits (TS: the same, from `numeric(12,8)`).
    #[serde(rename = "costUsd")]
    pub cost_usd: Option<String>,
    #[serde(rename = "isError")]
    pub is_error: bool,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

/// `GET /api/v1/arconte/runs/{runId}` (`RunDetailSchema`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArconteRunDetail {
    pub id: String,
    #[serde(rename = "runId")]
    pub run_id: String,
    #[serde(rename = "runTs")]
    pub run_ts: String,
    /// The prompt sent; `""` when the workflow default was used (TS stored `prompt ?? ''`).
    pub prompt: String,
    #[serde(rename = "schemaHint")]
    pub schema_hint: Option<String>,
    pub models: Vec<String>,
    #[serde(rename = "createdBy")]
    pub created_by: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub results: Vec<ArconteRunResultRow>,
}
