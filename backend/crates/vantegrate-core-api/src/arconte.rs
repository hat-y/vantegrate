//! `/api/v1/arconte` (T39, S2, S29, S31, ADR-0001 D45): port of
//! `braviktools-back/src/modules/arconte/*` (`arconte.routes.ts`, `.schema.ts`, `.service.ts`,
//! `.repo.ts`). Every route needs the `arconte` module licence (T35: 403 MODULE_NOT_LICENSED
//! first) and then the app grant `app.arconte:visible` without `app.arconte:hidden`, the same rule
//! that lists the Arconte app in `/navigation` (TS only required an authenticated user).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::DefaultBodyLimit;
use axum::extract::{FromRequestParts, Path, RawQuery, State};
use axum::http::request::Parts;
use axum::routing::{get, post};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Value, json};
use tokio::task::JoinSet;
use uuid::Uuid;
use vantegrate_core_store::arconte::{
    ArconteResultRow, ArconteRunRow, NewArconteResult, NewArconteRun,
};
use vantegrate_core_store::new_id;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::arconte::{
    ArconteProcessResponse, ArconteRunDetail, ArconteRunListItem, ArconteRunResultRow,
    ArconteRunsResponse, PROCESS_BODY_LIMIT,
};
use vantegrate_core_types::arconte::{
    ArconteProcessing, ArconteResult, MAX_MODEL_CHARS, MAX_MODELS,
};

use crate::ai_ledger::{self, Spend};
use crate::app::AppState;
use crate::arconte_documents::{Cap, require};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code, outbound_detail};
use crate::modules::{Arconte, RequireModule};
use crate::permission_sets::{begin, internal};
use axum::http::StatusCode;
use vantegrate_core_types::grants::{Action, ResourceType};

/// A validated `POST /process` body (`ArconteProcessBodySchema`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProcessInput {
    pub base64: String,
    pub mime: String,
    pub models: Vec<String>,
    pub prompt: Option<String>,
    pub schema_hint: Option<String>,
}

fn field(pointer: &str, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }
}

/// JS `a ?? b` over JSON members: the first one that is present and not `null`.
fn first_present<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    a.filter(|v| !v.is_null()).or(b)
}

/// `typeof v === 'string' ? v : ''` (routes.ts:58-65).
fn string_or_empty(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).unwrap_or_default().to_string()
}

/// `arconte.routes.ts:53-69` + `arconte.schema.ts:12-21`. Every violation is reported (Zod does
/// the same), at the JSON pointer of the member, with the TS message. Added over TS: a model id
/// longer than its `varchar(200)` column and NUL characters (Postgres text cannot hold them) are
/// 400s here, where TS answered 500 at the insert.
pub(crate) fn parse_process(body: &Value) -> Result<ProcessInput, ApiError> {
    let raw = body.as_object();
    let get = |k: &str| raw.and_then(|o| o.get(k));
    let file = get("file").and_then(Value::as_object);
    let from_file = |k: &str| file.and_then(|o| o.get(k));

    let base64 = string_or_empty(first_present(from_file("base64"), get("base64")));
    let mime = string_or_empty(first_present(from_file("type"), get("mime")));
    let models = match get("models") {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
    };
    let optional = |k: &str| get(k).and_then(Value::as_str).map(str::to_string);
    let (prompt, schema_hint) = (optional("prompt"), optional("schemaHint"));

    let mut errors = Vec::new();
    if base64.is_empty() {
        errors.push(field("/base64", "El archivo base64 es inválido."));
    }
    if mime.is_empty() {
        errors.push(field(
            "/mime",
            "No se pudo inferir el tipo de archivo del base64.",
        ));
    }
    if models.is_empty() {
        errors.push(field("/models", "Selecciona al menos un modelo."));
    } else if models.len() > MAX_MODELS {
        errors.push(field("/models", "Máximo 4 modelos por comparación."));
    }
    let mut names = Vec::with_capacity(models.len());
    for (i, model) in models.iter().enumerate() {
        let pointer = format!("/models/{i}");
        match model.as_str() {
            None => errors.push(field(&pointer, "Expected string")),
            Some("") => errors.push(field(&pointer, "El modelo no puede estar vacío.")),
            Some(m) if m.chars().count() > MAX_MODEL_CHARS => errors.push(field(
                &pointer,
                format!("El modelo no puede superar {MAX_MODEL_CHARS} caracteres."),
            )),
            Some(m) if m.contains('\0') => errors.push(field(
                &pointer,
                "El modelo no puede contener caracteres NUL.",
            )),
            Some(m) => names.push(m.to_string()),
        }
    }
    for (pointer, value) in [("/prompt", &prompt), ("/schemaHint", &schema_hint)] {
        if value.as_deref().is_some_and(|v| v.contains('\0')) {
            errors.push(field(pointer, "No puede contener caracteres NUL."));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(ProcessInput {
        base64,
        mime,
        models: names,
        prompt,
        schema_hint,
    })
}

/// `arconte.service.ts:40-50`: an explicit prompt wins, else a template around the schema hint,
/// else `None` (the n8n workflow then uses its own default prompt).
pub(crate) fn resolve_prompt(prompt: Option<&str>, schema_hint: Option<&str>) -> Option<String> {
    if let Some(p) = prompt.map(str::trim).filter(|p| !p.is_empty()) {
        return Some(p.to_string());
    }
    let hint = schema_hint.map(str::trim).filter(|h| !h.is_empty())?;
    Some(format!(
        "Sos un extractor de datos de documentos. Respondé SOLO con un objeto JSON válido, sin markdown, sin explicaciones, siguiendo EXACTAMENTE esta forma/campos:\n{hint}\nReglas: no inventes datos; usá null si no figura; montos numéricos; fechas YYYY-MM-DD."
    ))
}

/// Longest message kept in a result (`error.slice(0, 1000)`, service.ts:59).
const MAX_ERROR_CHARS: usize = 1000;
/// `numeric(12,8)` holds up to 9999.99999999.
const COST_LIMIT: f64 = 9_999.999_999_99;

fn clean_message(message: &str) -> String {
    message
        .chars()
        .filter(|c| *c != '\0')
        .take(MAX_ERROR_CHARS)
        .collect()
}

fn processing(model: &str, mime: &str) -> ArconteProcessing {
    ArconteProcessing {
        modelo: model.to_string(),
        tipo_archivo: mime.to_string(),
        tokens_entrada: None,
        tokens_salida: None,
        costo_usd: None,
        costo_por_1000_docs_usd: None,
        latencia_ms: None,
    }
}

/// `arconte.service.ts:54-71` (`makeErrorResult`): the model's slot with the message and no metrics.
pub(crate) fn failure(model: &str, mime: &str, message: &str) -> ArconteResult {
    error_result(processing(model, mime), message)
}

fn error_result(procesamiento: ArconteProcessing, message: &str) -> ArconteResult {
    ArconteResult {
        ok: false,
        modelo: procesamiento.modelo.clone(),
        documento: None,
        error: Some(clean_message(message)),
        is_error: true,
        procesamiento,
    }
}

/// A non-negative integer that fits `integer` (whole floats such as `7.0` count).
fn int(v: Option<&Value>) -> Option<i32> {
    let n = v?.as_i64().or_else(|| {
        let f = v?.as_f64()?;
        (f.fract() == 0.0 && f.abs() < 1e15).then_some(f as i64)
    })?;
    i32::try_from(n).ok().filter(|n| *n >= 0)
}

/// A non-negative decimal below `limit` as text with 8 fractional digits: the value is only
/// re-printed, never computed with (AGENTS.md rule 4); numeric strings are accepted like TS.
fn decimal(v: Option<&Value>, limit: f64) -> Option<String> {
    let x = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    (x.is_finite() && x >= 0.0 && x < limit).then(|| format!("{x:.8}"))
}

const NOT_READ: &str = "El servicio de lectura no pudo procesar el documento.";
const BAD_ANSWER: &str = "La respuesta del servicio de lectura no es válida.";
const NOT_PROCESSED: &str = "No se pudo procesar el documento con este modelo.";

/// What the flow says it used (`procesamiento`), with the values that do not fit dropped.
pub(crate) fn processing_of(body: Option<&Value>, model: &str, mime: &str) -> ArconteProcessing {
    let data = match body {
        Some(Value::Array(items)) => items.iter().find(|i| i.is_object()),
        other => other,
    };
    let proc = data
        .and_then(|d| d.get("procesamiento"))
        .and_then(Value::as_object)
        .map(|o| Value::Object(o.clone()));
    let p = |k: &str| proc.as_ref().and_then(|o| o.get(k));
    let reported = p("modelo")
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty() && m.chars().count() <= MAX_MODEL_CHARS && !m.contains('\0'));
    ArconteProcessing {
        modelo: reported.unwrap_or(model).to_string(),
        tipo_archivo: p("tipo_archivo")
            .and_then(Value::as_str)
            .unwrap_or(mime)
            .to_string(),
        tokens_entrada: int(p("tokens_entrada")),
        tokens_salida: int(p("tokens_salida")),
        costo_usd: decimal(p("costo_usd"), COST_LIMIT),
        costo_por_1000_docs_usd: decimal(p("costo_por_1000_docs_usd"), f64::INFINITY),
        latencia_ms: int(p("latencia_ms")),
    }
}

/// A result the provider worked for: it was read, or it says what it used. A call that never got an
/// answer spent nothing we know of.
pub(crate) fn answered(r: &ArconteResult) -> bool {
    r.ok || r.procesamiento.costo_usd.is_some() || r.procesamiento.tokens_entrada.is_some()
}

/// `arconte.service.ts:75-97` (`mapN8nResponse`). Differences: an answer with no JSON body is an
/// error result (TS `resp.json()` threw), `ok: true` without an object `documento`/`factura` is
/// one too (TS passed it through), and numbers that do not fit their column are dropped.
pub(crate) fn map_n8n(body: Option<&Value>, model: &str, mime: &str) -> ArconteResult {
    let Some(data) = body else {
        return failure(model, mime, BAD_ANSWER);
    };
    let procesamiento = processing_of(Some(data), model, mime);
    let modelo = procesamiento.modelo.clone();
    if data.get("ok") != Some(&Value::Bool(true)) {
        let cause = data.get("error").and_then(Value::as_str);
        tracing::warn!(event = "arconte.n8n.failed", error = ?cause, model);
        return error_result(procesamiento, NOT_READ);
    }
    let documento = first_present(data.get("documento"), data.get("factura"))
        .filter(|d| d.is_object())
        .cloned();
    let Some(documento) = documento else {
        tracing::warn!(event = "arconte.n8n.no_documento", model);
        return error_result(procesamiento, BAD_ANSWER);
    };
    // `\u0000` is how serde_json prints a NUL: jsonb cannot store it.
    if documento.to_string().contains("\\u0000") {
        tracing::warn!(event = "arconte.n8n.nul_documento", model);
        return error_result(procesamiento, BAD_ANSWER);
    }
    ArconteResult {
        ok: true,
        modelo,
        documento: Some(documento),
        error: None,
        is_error: false,
        procesamiento,
    }
}

/// `arconte.schema.ts:77-79`: `z.coerce.number().int().min(1).max(50).default(10)` on the query
/// string (`Number("")` is 0, so an empty value fails `min(1)`; a repeated key is not a number).
pub(crate) fn parse_limit(query: Option<&str>) -> Result<i64, ApiError> {
    let invalid = || {
        ApiError::validation(vec![field(
            "/limit",
            "limit must be an integer between 1 and 50",
        )])
    };
    let mut values = query
        .unwrap_or_default()
        .split('&')
        .filter_map(|pair| pair.split_once('=').or(Some((pair, ""))))
        .filter(|(k, _)| *k == "limit")
        .map(|(_, v)| v);
    let Some(value) = values.next() else {
        return Ok(DEFAULT_LIMIT);
    };
    if values.next().is_some() {
        return Err(invalid());
    }
    let n: f64 = if value.trim().is_empty() {
        0.0
    } else {
        value.trim().parse().map_err(|_| invalid())?
    };
    if n.fract() != 0.0 || !(1.0..=MAX_LIMIT as f64).contains(&n) {
        return Err(invalid());
    }
    Ok(n as i64)
}

const DEFAULT_LIMIT: i64 = 10;
const MAX_LIMIT: i64 = 50;

pub fn routes() -> Router<AppState> {
    Router::new()
        // Route-scoped 16 MiB body (arconte.routes.ts:51); `hardening` lifts the declared-length
        // check and the deadline for this one path.
        .route(
            "/process",
            post(process).layer(DefaultBodyLimit::max(PROCESS_BODY_LIMIT)),
        )
        .route("/runs", get(list_runs))
        .route("/runs/{run_id}", get(run_detail))
        .merge(crate::arconte_documents::routes())
}

/// Route guard of every Arconte route: the `arconte` module licence first (403
/// MODULE_NOT_LICENSED, before any capability or data error), then `app.arconte:visible` and not
/// `app.arconte:hidden` (403 FORBIDDEN), the rule `/navigation` uses to list the app (S29, D45).
pub struct ArconteAccess(pub Principal);

impl FromRequestParts<AppState> for ArconteAccess {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let RequireModule { principal, .. } =
            RequireModule::<Arconte>::from_request_parts(parts, state).await?;
        principal.require(ResourceType::App, APP_SLUG, Action::Visible)?;
        if !crate::navigation::app_visible(&principal, APP_SLUG) {
            return Err(ApiError::forbidden(format!(
                "app '{APP_SLUG}' is hidden for this user"
            )));
        }
        Ok(Self(principal))
    }
}

const APP_SLUG: &str = "arconte";

pub(crate) fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `POST /process` (`arconte.routes.ts:45-72`, `arconte.service.ts:101-175`): validate, then fan
/// out to the n8n workflow once per model, concurrently; one model failing is its own error
/// result, never a failed run; then persist the run and answer 200 `{ok, runId, results}`.
async fn process(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    body: Bytes,
) -> Result<Json<ArconteProcessResponse>, ApiError> {
    // A reading is paid and stored: what uploading a document asks (S20).
    require(&principal, Cap::Edit)?;
    let body: Value = parse_json(&body)?;
    let input = parse_process(&body)?;
    drop(body);
    // service.ts:105-113: no webhook configured = 503 (TS code ARCONTE_BACKEND_NOT_CONFIGURED,
    // here the shared UPSTREAM_NOT_CONFIGURED of every outbound client, D42/D45).
    let client = state.outbound.arconte()?.clone();
    let mut tx = begin(&state, &principal.tenant).await?;
    crate::ai_usage::ensure_open(&mut tx, "arconte").await?;
    drop(tx);

    let prompt = resolve_prompt(input.prompt.as_deref(), input.schema_hint.as_deref());
    let run_ts = Utc::now();
    let mut tasks = JoinSet::new();
    for (position, model) in input.models.iter().enumerate() {
        let client = client.clone();
        let (model, mime) = (model.clone(), input.mime.clone());
        // service.ts:123-128: { base64, mime, model, prompt? }.
        let mut payload = json!({ "base64": input.base64, "mime": mime, "model": model });
        if let Some(p) = &prompt {
            payload["prompt"] = Value::String(p.clone());
        }
        tasks.spawn(async move {
            let result = match client.post(&payload).await {
                Ok(answer) => map_n8n(answer.body.as_ref(), &model, &mime),
                Err(e) => {
                    tracing::warn!(event = "arconte.process.n8n", error = %e, model);
                    failure(&model, &mime, outbound_detail(&e))
                }
            };
            (position, result)
        });
    }
    let mut results: Vec<Option<ArconteResult>> = vec![None; input.models.len()];
    while let Some(done) = tasks.join_next().await {
        match done {
            Ok((position, result)) => results[position] = Some(result),
            Err(e) => tracing::error!(error = %e, "arconte model task failed"),
        }
    }
    let results: Vec<ArconteResult> = results
        .into_iter()
        .zip(&input.models)
        .map(|(r, model)| r.unwrap_or_else(|| failure(model, &input.mime, NOT_PROCESSED)))
        .collect();

    // service.ts:154-172: header and results in one transaction, `created_by` from the token.
    let run_id = new_id();
    let run = NewArconteRun {
        id: run_id,
        run_ts,
        prompt: prompt.unwrap_or_default(),
        schema_hint: input.schema_hint,
        models: input.models,
        created_by: principal.user.id,
        results: results
            .iter()
            .enumerate()
            .map(|(position, r)| NewArconteResult {
                position: position as i16,
                model: r.modelo.clone(),
                response: r.documento.clone(),
                error: r.error.clone(),
                latency_ms: r.procesamiento.latencia_ms,
                prompt_tokens: r.procesamiento.tokens_entrada,
                completion_tokens: r.procesamiento.tokens_salida,
                cost_usd: r.procesamiento.costo_usd.clone(),
                is_error: !r.ok,
            })
            .collect(),
    };
    let spend = Spend::arconte_test(principal.user.id);
    let spent: Vec<_> = results
        .iter()
        .filter(|r| answered(r))
        .map(|r| spend.processing(&r.procesamiento))
        .collect();
    ai_ledger::record(&state.store, &principal.tenant, &spent).await;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.insert_arconte_run(&run)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ArconteProcessResponse {
        ok: true,
        run_id: run_id.to_string(),
        results,
    }))
}

fn list_item(row: ArconteRunRow) -> ArconteRunListItem {
    ArconteRunListItem {
        id: row.id.to_string(),
        run_id: row.id.to_string(),
        run_ts: iso(row.run_ts),
        models: row.models,
        created_by: row.created_by.to_string(),
    }
}

/// `GET /runs` (`arconte.routes.ts:76-86`, `.service.ts:208-223`): the caller's own runs, newest
/// first.
async fn list_runs(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    RawQuery(query): RawQuery,
) -> Result<Json<ArconteRunsResponse>, ApiError> {
    let limit = parse_limit(query.as_deref())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx
        .list_arconte_runs(principal.user.id, limit)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ArconteRunsResponse {
        runs: rows.into_iter().map(list_item).collect(),
    }))
}

fn result_row(row: ArconteResultRow) -> ArconteRunResultRow {
    ArconteRunResultRow {
        result_id: row.id.to_string(),
        model: row.model,
        response: row.response.and_then(|r| serde_json::from_str(&r).ok()),
        error: row.error,
        latency_ms: row.latency_ms,
        prompt_tokens: row.prompt_tokens,
        completion_tokens: row.completion_tokens,
        cost_usd: row.cost_usd,
        is_error: row.is_error,
        created_at: iso(row.created_at),
    }
}

/// `GET /runs/{runId}` (`arconte.routes.ts:90-100`, `.service.ts:232-267`): one of the caller's
/// runs with its results; 404 ARCONTE_RUN_NOT_FOUND for an unknown id, another user's run and
/// another tenant's run alike (existence is not leaked; an id that is not a UUID cannot exist).
async fn run_detail(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(run_id): Path<String>,
) -> Result<Json<ArconteRunDetail>, ApiError> {
    let not_found = || {
        ApiError::new(
            StatusCode::NOT_FOUND,
            code::ARCONTE_RUN_NOT_FOUND,
            "Run not found",
        )
    };
    let id = Uuid::parse_str(&run_id).map_err(|_| not_found())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let (run, results) = tx
        .find_arconte_run(id, principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    Ok(Json(ArconteRunDetail {
        id: run.id.to_string(),
        run_id: run.id.to_string(),
        run_ts: iso(run.run_ts),
        prompt: run.prompt,
        schema_hint: run.schema_hint,
        models: run.models,
        created_by: run.created_by.to_string(),
        created_at: iso(run.created_at),
        results: results.into_iter().map(result_row).collect(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pointers(e: &ApiError) -> Vec<(&str, &str)> {
        e.errors
            .iter()
            .map(|f| (f.pointer.as_str(), f.detail.as_str()))
            .collect()
    }

    #[test]
    fn a_flat_body_is_accepted_and_the_models_keep_their_order() {
        let got = parse_process(&json!({
            "base64": "QUJD", "mime": "application/pdf", "models": ["b/two", "a/one"],
            "prompt": "extrae", "schemaHint": "{\"total\":0}"
        }))
        .unwrap();
        assert_eq!(got.base64, "QUJD");
        assert_eq!(got.mime, "application/pdf");
        assert_eq!(got.models, ["b/two", "a/one"]);
        assert_eq!(got.prompt.as_deref(), Some("extrae"));
        assert_eq!(got.schema_hint.as_deref(), Some("{\"total\":0}"));
    }

    #[test]
    fn the_legacy_file_wrapper_wins_over_the_flat_members_and_null_falls_through() {
        // arconte.routes.ts:58-65: `file.base64 ?? raw.base64`, `file.type ?? raw.mime`.
        let got = parse_process(&json!({
            "file": {"name": "a.pdf", "type": "image/png", "base64": "WFla"},
            "base64": "flat", "mime": "flat/mime", "models": ["m/x"]
        }))
        .unwrap();
        assert_eq!(
            (got.base64.as_str(), got.mime.as_str()),
            ("WFla", "image/png")
        );
        let got = parse_process(&json!({
            "file": {"base64": null, "type": null},
            "base64": "flat", "mime": "flat/mime", "models": ["m/x"]
        }))
        .unwrap();
        assert_eq!(
            (got.base64.as_str(), got.mime.as_str()),
            ("flat", "flat/mime")
        );
        // A non-string present value is "" (no fallback), so it fails the min(1) rule.
        let err = parse_process(&json!({
            "file": {"base64": 5, "type": "image/png"}, "base64": "flat", "models": ["m/x"]
        }))
        .unwrap_err();
        assert_eq!(
            pointers(&err),
            [("/base64", "El archivo base64 es inválido.")]
        );
    }

    #[test]
    fn every_rule_reports_the_ts_message_at_its_pointer() {
        let err = parse_process(&json!({})).unwrap_err();
        assert_eq!(err.status.as_u16(), 400);
        assert_eq!(err.code, "VALIDATION_ERROR");
        assert_eq!(
            pointers(&err),
            [
                ("/base64", "El archivo base64 es inválido."),
                ("/mime", "No se pudo inferir el tipo de archivo del base64."),
                ("/models", "Selecciona al menos un modelo."),
            ]
        );
        let five = json!(["a", "b", "c", "d", "e"]);
        let err = parse_process(&json!({"base64": "x", "mime": "y", "models": five})).unwrap_err();
        assert_eq!(
            pointers(&err),
            [("/models", "Máximo 4 modelos por comparación.")]
        );
        // Not an array is the same as empty (routes.ts:66).
        let err = parse_process(&json!({"base64": "x", "mime": "y", "models": "m/x"})).unwrap_err();
        assert_eq!(
            pointers(&err),
            [("/models", "Selecciona al menos un modelo.")]
        );
        // Non-objects behave like an empty body.
        for body in [json!(null), json!([]), json!("text"), json!(7)] {
            assert_eq!(parse_process(&body).unwrap_err().errors.len(), 3, "{body}");
        }
    }

    #[test]
    fn each_model_is_a_non_empty_string_within_the_column_size() {
        let long = "m".repeat(201);
        let err = parse_process(&json!({
            "base64": "x", "mime": "y", "models": ["ok/m", "", 5, long]
        }))
        .unwrap_err();
        let got = pointers(&err);
        assert_eq!(got.len(), 3, "{got:?}");
        assert_eq!(got[0].0, "/models/1");
        assert_eq!(got[1].0, "/models/2");
        assert_eq!(got[2].0, "/models/3");
        let max = "m".repeat(200);
        assert!(parse_process(&json!({"base64": "x", "mime": "y", "models": [max]})).is_ok());
    }

    #[test]
    fn nul_characters_are_a_400_not_a_database_error() {
        for body in [
            json!({"base64": "x", "mime": "y", "models": ["a\u{0}b"]}),
            json!({"base64": "x", "mime": "y", "models": ["a"], "prompt": "p\u{0}"}),
            json!({"base64": "x", "mime": "y", "models": ["a"], "schemaHint": "\u{0}"}),
        ] {
            let err = parse_process(&body).unwrap_err();
            assert_eq!(err.errors.len(), 1, "{body}");
        }
    }

    #[test]
    fn prompt_and_schema_hint_are_optional_and_non_strings_are_ignored() {
        let got = parse_process(&json!({
            "base64": "x", "mime": "y", "models": ["a"], "prompt": 5, "schemaHint": {"a": 1}
        }))
        .unwrap();
        assert_eq!((got.prompt, got.schema_hint), (None, None));
    }

    #[test]
    fn the_prompt_is_the_trimmed_prompt_then_the_schema_template_then_nothing() {
        assert_eq!(
            resolve_prompt(Some("  extrae  "), Some("{}")).as_deref(),
            Some("extrae")
        );
        assert_eq!(resolve_prompt(None, None), None);
        assert_eq!(resolve_prompt(Some("   "), Some("  \n ")), None);
        let hinted = resolve_prompt(Some(" "), Some(" {\"total\": 0} ")).unwrap();
        assert_eq!(
            hinted,
            "Sos un extractor de datos de documentos. Respondé SOLO con un objeto JSON válido, sin markdown, sin explicaciones, siguiendo EXACTAMENTE esta forma/campos:\n{\"total\": 0}\nReglas: no inventes datos; usá null si no figura; montos numéricos; fechas YYYY-MM-DD."
        );
    }

    #[test]
    fn a_failure_keeps_the_model_and_mime_with_empty_metrics_and_a_capped_message() {
        let r = failure("m/x", "image/png", &"e".repeat(1500));
        assert!(!r.ok && r.is_error && r.documento.is_none());
        assert_eq!(r.modelo, "m/x");
        assert_eq!(r.error.as_ref().unwrap().chars().count(), 1000);
        let p = &r.procesamiento;
        assert_eq!(
            (p.modelo.as_str(), p.tipo_archivo.as_str()),
            ("m/x", "image/png")
        );
        assert_eq!(
            (
                &p.tokens_entrada,
                &p.tokens_salida,
                &p.costo_usd,
                &p.latencia_ms
            ),
            (&None, &None, &None, &None)
        );
        assert_eq!(p.costo_por_1000_docs_usd, None);
    }

    #[test]
    fn an_ok_answer_maps_the_documento_and_the_metrics() {
        let r = map_n8n(
            Some(&json!({
                "ok": true,
                "documento": {"total": 12.5},
                "procesamiento": {
                    "modelo": "m/real", "tipo_archivo": "pdf", "tokens_entrada": 100,
                    "tokens_salida": 20, "costo_usd": 0.0012, "costo_por_1000_docs_usd": 1.2,
                    "latencia_ms": 850
                }
            })),
            "m/asked",
            "application/pdf",
        );
        assert!(r.ok && !r.is_error && r.error.is_none());
        assert_eq!(r.documento, Some(json!({"total": 12.5})));
        assert_eq!(
            r.modelo, "m/real",
            "the model n8n reports wins (service.ts:83)"
        );
        let p = r.procesamiento;
        assert_eq!(p.tipo_archivo, "pdf");
        assert_eq!(
            (p.tokens_entrada, p.tokens_salida, p.latencia_ms),
            (Some(100), Some(20), Some(850))
        );
        assert_eq!(p.costo_usd.as_deref(), Some("0.00120000"));
        assert_eq!(p.costo_por_1000_docs_usd.as_deref(), Some("1.20000000"));
    }

    #[test]
    fn factura_is_the_legacy_name_of_the_documento() {
        let r = map_n8n(
            Some(&json!({"ok": true, "factura": {"n": 1}})),
            "m/x",
            "image/png",
        );
        assert_eq!(r.documento, Some(json!({"n": 1})));
        assert_eq!(r.modelo, "m/x");
        assert_eq!(
            r.procesamiento.tipo_archivo, "image/png",
            "defaults to the request mime"
        );
        let both = json!({"ok": true, "documento": {"a": 1}, "factura": {"b": 2}});
        assert_eq!(
            map_n8n(Some(&both), "m", "t").documento,
            Some(json!({"a": 1}))
        );
    }

    #[test]
    fn ok_false_keeps_the_metrics_not_the_workflow_text_and_anything_else_is_an_error_result() {
        let r = map_n8n(
            Some(
                &json!({"ok": false, "error": "rate limited", "procesamiento": {"latencia_ms": 12}}),
            ),
            "m/x",
            "t",
        );
        assert!(!r.ok && r.is_error && r.documento.is_none());
        assert_eq!(r.error.as_deref(), Some(NOT_READ));
        assert_eq!(r.procesamiento.latencia_ms, Some(12));
        // service.ts:85: no message -> the default one; `ok` must be exactly true.
        for body in [
            json!({"ok": false}),
            json!({"ok": "yes", "documento": {}}),
            json!([1]),
            json!({}),
        ] {
            let r = map_n8n(Some(&body), "m/x", "t");
            assert!(!r.ok, "{body}");
            assert_eq!(r.error.as_deref(), Some(NOT_READ), "{body}");
        }
        // ok=true without an object documento (TS passed null/garbage through): an error result.
        for body in [
            json!({"ok": true}),
            json!({"ok": true, "documento": "text"}),
            json!({"ok": true, "documento": [1]}),
        ] {
            let r = map_n8n(Some(&body), "m/x", "t");
            assert!(!r.ok && r.documento.is_none(), "{body}");
            assert_eq!(r.error.as_deref(), Some(BAD_ANSWER));
        }
        // An empty or non-JSON answer (TS: resp.json() threw).
        let r = map_n8n(None, "m/x", "t");
        assert_eq!(r.error.as_deref(), Some(BAD_ANSWER));
    }

    #[test]
    fn metrics_that_do_not_fit_the_columns_are_dropped_not_a_500() {
        let r = map_n8n(
            Some(&json!({"ok": true, "documento": {}, "procesamiento": {
                "tokens_entrada": -1, "tokens_salida": 2.5, "latencia_ms": 3000000000u64,
                "costo_usd": 10000, "costo_por_1000_docs_usd": -3, "modelo": ""
            }})),
            "m/x",
            "t",
        );
        let p = r.procesamiento;
        assert_eq!(
            (p.tokens_entrada, p.tokens_salida, p.latencia_ms),
            (None, None, None)
        );
        assert_eq!((p.costo_usd, p.costo_por_1000_docs_usd), (None, None));
        assert_eq!(p.modelo, "m/x");
        // Numeric strings and whole floats are accepted, like TS String(costUsd).
        let r = map_n8n(
            Some(&json!({"ok": true, "documento": {}, "procesamiento": {
                "costo_usd": "0.5", "tokens_entrada": 7.0
            }})),
            "m/x",
            "t",
        );
        assert_eq!(r.procesamiento.costo_usd.as_deref(), Some("0.50000000"));
        assert_eq!(r.procesamiento.tokens_entrada, Some(7));
    }

    #[test]
    fn a_documento_with_nul_characters_is_an_error_result() {
        let r = map_n8n(
            Some(&json!({"ok": true, "documento": {"a": "x\u{0}y"}})),
            "m",
            "t",
        );
        assert!(!r.ok);
        assert_eq!(r.error.as_deref(), Some(BAD_ANSWER));
        let r = failure("m", "t", "bad\u{0}news");
        assert_eq!(r.error.as_deref(), Some("badnews"));
    }

    #[test]
    fn limit_defaults_to_10_and_must_be_an_integer_from_1_to_50() {
        assert_eq!(parse_limit(None).unwrap(), 10);
        assert_eq!(parse_limit(Some("")).unwrap(), 10);
        assert_eq!(parse_limit(Some("other=1")).unwrap(), 10);
        assert_eq!(parse_limit(Some("limit=1")).unwrap(), 1);
        assert_eq!(parse_limit(Some("x=2&limit=50")).unwrap(), 50);
        assert_eq!(parse_limit(Some("limit=1e1")).unwrap(), 10);
        for bad in [
            "limit=0",
            "limit=51",
            "limit=-1",
            "limit=2.5",
            "limit=abc",
            "limit=",
            "limit=1&limit=2",
        ] {
            let e = parse_limit(Some(bad)).unwrap_err();
            assert_eq!(
                (e.status.as_u16(), e.code),
                (400, "VALIDATION_ERROR"),
                "{bad}"
            );
            assert_eq!(e.errors[0].pointer, "/limit", "{bad}");
        }
    }
}
