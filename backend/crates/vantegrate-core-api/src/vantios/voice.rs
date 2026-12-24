//! VantiOS voice notes (S8 of vantios-knowledge): the audio of a message, transcribed once.
//!
//! Routes under `/api/v1/ai` (all behind [`VantiosUser`], so the `vantios` licence and
//! `tool.vantios:execute` come first):
//!
//! - `GET /voice/config`: what the Composer may offer. `enabled` is the tenant setting
//!   `voice_enabled` AND the caller's grant `tool.vantios-voice:execute` AND a configured
//!   transcription provider; the backend decides, the screen only shows it.
//! - `POST /threads/:id/voice`: one `multipart/form-data` with the recording (`audio`) and the
//!   seconds it lasted (`seconds`, optional) into the caller's own conversation. The audio is read
//!   into memory, its REAL type is checked on the bytes ([`detect`]), it is sent ONCE to the
//!   transcription provider and then dropped: it is never written to object storage or to a table.
//!   The answer is the transcript; the client then sends it as the text of a run with
//!   `voiceSeconds`, which stores the message marked as a voice note (the model receives text only).
//!
//! The transcription is one row of the usage ledger (`source = 'voice'`, no run). OpenRouter's
//! answer carries `usage.cost` (USD) when it prices the call; when it does not, the row is still
//! written with the tokens it reported and a cost of 0 (the call is counted, its price is not
//! invented). The monthly budget and the per-person cap gate a note like any turn: a spent budget
//! with the `pause` policy refuses it (429) before any audio leaves the server.

use std::time::Instant;

use axum::Json;
use axum::extract::{Path, Request, State};
use axum::http::{StatusCode, header};
use base64::Engine;
use uuid::Uuid;
use vantegrate_core_outbound::{
    LlmError, Transcription, TranscriptionProvider, TranscriptionRequest,
};
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::vantios::{
    TOOL_VOICE, VantiosVoiceConfigDto, VantiosVoiceTranscriptDto,
};

use super::VantiosUser;
use super::run;
use crate::abuse_limit::VantiosAction;
use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::multipart;
use crate::permission_sets::{begin, internal};

/// Multipart framing (boundary lines, headers, the `seconds` field) allowed on top of the audio.
const FRAMING_BYTES: usize = 64 * 1024;
/// What a second of audio may weigh at most (48 kB: 16-bit 24 kHz mono WAV; the browsers' own
/// webm/opus and mp4/aac are a tenth of that). The size bound of a note is `max_voice_seconds` times
/// this, plus [`CONTAINER_SLACK`]: it keeps the endpoint from being a free upload.
const MAX_BYTES_PER_SECOND: usize = 48_000;
const CONTAINER_SLACK: usize = 16 * 1024;
/// Longest note any tenant can allow (the setting is checked to 1..=600 in Setup).
const MAX_SETTING_SECONDS: usize = 600;
/// The request-body ceiling `hardening` allows for a voice note: the longest note plus framing.
pub const UPLOAD_BODY_LIMIT: usize =
    MAX_SETTING_SECONDS * MAX_BYTES_PER_SECOND + CONTAINER_SLACK + FRAMING_BYTES;
/// Characters of transcript kept: the longest message a run accepts.
const MAX_TRANSCRIPT_CHARS: usize = 8_000;

/// Media types the Composer is told to record (the bytes decide, not this list).
const ACCEPT: [&str; 5] = [
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/wav",
    "audio/mpeg",
];

/// `POST /api/v1/ai/threads/{id}/voice`, the request `hardening` gives the voice body limit.
pub fn is_upload_path(path: &str) -> bool {
    path.strip_prefix("/api/v1/ai/threads/")
        .and_then(|rest| rest.strip_suffix("/voice"))
        .is_some_and(|id| !id.is_empty() && !id.contains('/'))
}

/// The real type of an audio, read from its first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Audio {
    /// Container name the provider expects.
    pub format: &'static str,
}

/// Magic numbers of the containers browsers and phones produce: WebM/Matroska (EBML), Ogg, MP4/M4A
/// (an ISO `ftyp` box), WAV (`RIFF....WAVE`) and MP3 (ID3 tag or an MPEG frame sync). `None` for
/// anything else, whatever the file was called.
pub fn detect(bytes: &[u8]) -> Option<Audio> {
    let format = if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        "webm"
    } else if bytes.starts_with(b"OggS") {
        "ogg"
    } else if bytes.get(4..8) == Some(b"ftyp") {
        "m4a"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        "wav"
    } else if bytes.starts_with(b"ID3") || matches!(bytes, [0xFF, b, ..] if b & 0xE0 == 0xE0) {
        "mp3"
    } else {
        return None;
    };
    Some(Audio { format })
}

fn problem(
    status: StatusCode,
    code: &'static str,
    detail: impl Into<String>,
    pointer: &str,
) -> ApiError {
    let detail = detail.into();
    let mut e = ApiError::new(status, code, detail.clone());
    e.errors = vec![FieldError {
        pointer: pointer.into(),
        detail,
    }];
    e
}

fn bad_form(detail: &str, pointer: &str) -> ApiError {
    problem(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", detail, pointer)
}

fn disabled() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "VANTIOS_VOICE_DISABLED",
        "Tu organización no tiene activadas las notas de voz en VantiOS.",
    )
}

fn require_grant(principal: &Principal) -> Result<(), ApiError> {
    principal.require(ResourceType::Tool, TOOL_VOICE, Action::Execute)
}

/// Sending a voice note (the run that carries it, or the upload) needs the grant and the tenant
/// setting.
pub(super) fn ensure_allowed(principal: &Principal, enabled: bool) -> Result<(), ApiError> {
    require_grant(principal)?;
    if enabled { Ok(()) } else { Err(disabled()) }
}

/// The tenant's `max_voice_seconds` as a count (the table checks 1..=600).
pub(super) fn max_seconds(setting: i32) -> u32 {
    u32::try_from(setting).unwrap_or(1).clamp(1, 600)
}

/// The `voiceSeconds` of a run: a whole number of seconds within the tenant's limit.
pub(super) fn check_seconds(seconds: u32, max_voice_seconds: i32) -> Result<i32, ApiError> {
    let max = max_seconds(max_voice_seconds);
    if (1..=max).contains(&seconds) {
        Ok(i32::try_from(seconds).unwrap_or(1))
    } else {
        Err(bad_form(
            "La duración de la nota de voz no es válida.",
            "/voiceSeconds",
        ))
    }
}

fn plural_seconds(n: u32) -> String {
    if n == 1 {
        "1 segundo".into()
    } else {
        format!("{n} segundos")
    }
}

fn too_long(max: u32) -> ApiError {
    problem(
        StatusCode::PAYLOAD_TOO_LARGE,
        "VANTIOS_VOICE_TOO_LONG",
        format!(
            "La nota de voz supera el máximo de {}.",
            plural_seconds(max)
        ),
        "/audio",
    )
}

// ── Config ─────────────────────────────────────────────────────────────────────────────────────

pub(super) async fn config(
    State(state): State<AppState>,
    guard: VantiosUser,
) -> Result<Json<VantiosVoiceConfigDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    Ok(Json(VantiosVoiceConfigDto {
        enabled: settings.voice_enabled
            && require_grant(&guard.principal).is_ok()
            && crate::external_credentials::openrouter_for(&state, &mut tx)
                .await
                .is_ok_and(|o| o.transcriber().is_some()),
        max_seconds: max_seconds(settings.max_voice_seconds),
        accept: ACCEPT.iter().map(ToString::to_string).collect(),
    }))
}

// ── Transcription ──────────────────────────────────────────────────────────────────────────────

/// What the provider's failure is told to the person (the upstream text is never shown).
fn transcription_error(e: &LlmError) -> ApiError {
    match e {
        LlmError::RateLimited { retry_after } => {
            let mut err = ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "VANTIOS_TRANSCRIPTION_BUSY",
                "El servicio de transcripción está saturado y no pudo procesar la nota de voz. Probá de nuevo en unos segundos.",
            );
            err.retry_after = Some(retry_after.map_or(10, |d| d.as_secs().max(1)));
            err
        }
        LlmError::Timeout => ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "VANTIOS_TRANSCRIPTION_TIMEOUT",
            "La transcripción de la nota de voz tardó demasiado. Probá de nuevo.",
        ),
        LlmError::NotConfigured => unavailable(),
        LlmError::Upstream { .. } | LlmError::Malformed { .. } | LlmError::Unreachable => {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                "VANTIOS_TRANSCRIPTION_FAILED",
                "No se pudo transcribir la nota de voz. Probá de nuevo.",
            )
        }
    }
}

fn unavailable() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "VANTIOS_VOICE_UNAVAILABLE",
        "Las notas de voz no están disponibles en este momento.",
    )
}

/// The language hint of the provider: the language of the person's `voiceLanguage` preference
/// (`es-AR` is `es`). A three-letter language has no ISO 639-1 code, so no hint is sent.
fn language_hint(voice_language: &str) -> Option<String> {
    let language = voice_language.split('-').next().unwrap_or_default();
    (language.len() == 2 && language.chars().all(|c| c.is_ascii_lowercase()))
        .then(|| language.to_string())
}

fn token_column(tokens: Option<u64>) -> i32 {
    tokens.map_or(0, |t| i32::try_from(t).unwrap_or(i32::MAX))
}

/// `POST /api/v1/ai/threads/{id}/voice`. Order of answers: session 401, licence 403,
/// `tool.vantios:execute` 403, `tool.vantios-voice:execute` 403, the setting off 403
/// `VANTIOS_VOICE_DISABLED`, unknown or foreign conversation 404, VantiOS disabled or the budget
/// paused 403/429, no provider 503; then, with the body: 413 `VANTIOS_VOICE_TOO_LONG` over the
/// duration or its size, 400 for a malformed form, 415 `VANTIOS_VOICE_TYPE` when the bytes are not
/// audio of an accepted type; then the provider's failures (502, 503, 504) and 422 for a note with
/// nothing intelligible. Nothing is stored on any failure.
pub(super) async fn transcribe(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(thread_id): Path<Uuid>,
    request: Request,
) -> Result<Json<VantiosVoiceTranscriptDto>, ApiError> {
    let principal = guard.principal;
    require_grant(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    if !settings.voice_enabled {
        return Err(disabled());
    }
    tx.find_ai_thread(thread_id, principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let spent = tx
        .ai_usage_month_to_date_micro_usd()
        .await
        .map_err(|e| internal(&e))?;
    let user_spent = tx
        .ai_usage_month_to_date_micro_usd_for_user(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    // The same budget and per-person cap as a turn; `degrade` has nothing to degrade here.
    run::choose_model(&settings, spent, user_spent)
        .map_err(|gate| run::gate_error(gate, chrono::Utc::now()))?;
    crate::ai_usage::ensure_open(&mut tx, "vantios").await?;
    state.abuse_limiter.vantios(
        VantiosAction::Voice,
        principal.tenant.id(),
        principal.user.id,
        Instant::now(),
    )?;
    let prefs = tx
        .ai_user_prefs(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    // The tenant's own OpenRouter key when it has one, else the platform's (S12).
    let openrouter = crate::external_credentials::openrouter_for(&state, &mut tx).await?;
    drop(tx);
    let transcriber = openrouter.transcriber().ok_or_else(unavailable)?;

    let max = max_seconds(settings.max_voice_seconds);
    let limit = usize::try_from(max).unwrap_or(1) * MAX_BYTES_PER_SECOND + CONTAINER_SLACK;
    let (parts, body) = request.into_parts();
    let bytes = axum::body::to_bytes(body, limit + FRAMING_BYTES)
        .await
        .map_err(|_| too_long(max))?;
    let boundary = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(multipart::boundary)
        .ok_or_else(|| {
            bad_form(
                "El cuerpo debe ser multipart/form-data con el audio.",
                "/audio",
            )
        })?;
    let form = multipart::parse(&bytes, &boundary).map_err(|d| bad_form(d, "/audio"))?;
    let mut audio_parts = form.iter().filter(|p| p.name == "audio");
    let audio = audio_parts
        .next()
        .filter(|_| audio_parts.next().is_none())
        .ok_or_else(|| bad_form("Se espera un único audio en el campo `audio`.", "/audio"))?;
    let reported = match form.iter().find(|p| p.name == "seconds") {
        None => None,
        Some(p) => Some(
            std::str::from_utf8(p.data)
                .ok()
                .and_then(|s| s.trim().parse::<u32>().ok())
                .filter(|s| *s >= 1)
                .ok_or_else(|| {
                    bad_form("La duración de la nota de voz no es válida.", "/seconds")
                })?,
        ),
    };
    if reported.is_some_and(|s| s > max) || audio.data.len() > limit {
        return Err(too_long(max));
    }
    if audio.data.is_empty() {
        return Err(bad_form("La nota de voz está vacía.", "/audio"));
    }
    let detected = detect(audio.data).ok_or_else(|| {
        problem(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "VANTIOS_VOICE_TYPE",
            "Ese audio no se puede transcribir. Se aceptan notas de voz WebM, Ogg, MP4/M4A, WAV y MP3.",
            "/audio",
        )
    })?;

    // The only copy of the audio that is ever made leaves with this request; nothing below keeps it.
    let transcription = transcriber
        .transcribe(TranscriptionRequest {
            model: None,
            audio_base64: base64::engine::general_purpose::STANDARD.encode(audio.data),
            format: detected.format,
            language: language_hint(&prefs.voice_language),
        })
        .await
        .map_err(|e| {
            tracing::warn!(error = %e, thread_id = %thread_id, "vantios: transcription failed");
            transcription_error(&e)
        })?;
    record_usage(&state, &principal, &transcription).await;
    if transcription.text.is_empty() {
        return Err(problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "VANTIOS_TRANSCRIPTION_EMPTY",
            "No se entendió nada en la nota de voz. Probá grabarla de nuevo, más cerca del micrófono.",
            "/audio",
        ));
    }
    let seconds = reported
        .or_else(|| {
            transcription
                .seconds
                .map(|s| s.round().max(1.0).min(f64::from(max)) as u32)
        })
        .unwrap_or(1);
    let text: String = transcription
        .text
        .chars()
        .take(MAX_TRANSCRIPT_CHARS)
        .collect();
    let truncated = text.chars().count() < transcription.text.chars().count();
    Ok(Json(VantiosVoiceTranscriptDto {
        text,
        seconds,
        truncated,
    }))
}

/// One row of the ledger for the call, written after the provider answered: a call that failed
/// before an answer costs nothing and leaves no row. A row that cannot be written is logged (the
/// person already has what they asked for); it never fails the note.
async fn record_usage(state: &AppState, principal: &Principal, t: &Transcription) {
    let entry = AiUsageEntry {
        user_id: Some(principal.user.id),
        run_id: None,
        app: "vantios".into(),
        source: "voice".into(),
        model: t.model.clone(),
        tokens_in: token_column(t.input_tokens),
        tokens_cached: 0,
        tokens_out: token_column(t.output_tokens),
        // No reported cost: 0. The row still counts the call; the price is not invented.
        cost_micro_usd: t.cost_micro_usd.unwrap_or(0),
        cost_known: t.cost_micro_usd.is_some(),
    };
    let result = async {
        let mut tx = begin(state, &principal.tenant).await?;
        tx.insert_ai_usage(&entry).await.map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))
    }
    .await;
    if result.is_err() {
        tracing::warn!(user_id = %principal.user.id, "vantios: transcription ledger row not stored");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_real_container_is_read_from_the_first_bytes() {
        let pad = [0u8; 16];
        let with = |head: &[u8]| [head, &pad].concat();
        assert_eq!(
            detect(&with(&[0x1A, 0x45, 0xDF, 0xA3])).unwrap().format,
            "webm"
        );
        assert_eq!(detect(&with(b"OggS")).unwrap().format, "ogg");
        assert_eq!(detect(&with(b"\0\0\0\x20ftypisom")).unwrap().format, "m4a");
        assert_eq!(
            detect(&with(b"RIFF\x24\0\0\0WAVEfmt ")).unwrap().format,
            "wav"
        );
        assert_eq!(detect(&with(b"ID3\x03")).unwrap().format, "mp3");
        assert_eq!(detect(&with(&[0xFF, 0xFB, 0x90])).unwrap().format, "mp3");
        for not_audio in [
            &with(b"\x89PNG\r\n\x1a\n")[..],
            &with(b"%PDF-1.7")[..],
            &with(b"RIFF\x24\0\0\0AVI LIST")[..],
            &with(b"\0\0\0\x20moovisom")[..],
            &with(&[0xFF, 0x10])[..],
            b"hola",
            b"",
        ] {
            assert!(detect(not_audio).is_none(), "{not_audio:?}");
        }
    }

    #[test]
    fn the_upload_path_is_exactly_a_thread_voice_post() {
        let id = Uuid::now_v7();
        assert!(is_upload_path(&format!("/api/v1/ai/threads/{id}/voice")));
        for other in [
            "/api/v1/ai/threads//voice",
            "/api/v1/ai/threads/a/b/voice",
            "/api/v1/ai/voice/config",
            "/api/v1/ai/threads/x/attachments",
            "/api/v1/ai/threads/x/runs",
        ] {
            assert!(!is_upload_path(other), "{other}");
        }
    }

    #[test]
    fn the_language_hint_is_the_two_letter_language_of_the_preference() {
        assert_eq!(language_hint("es-AR").as_deref(), Some("es"));
        assert_eq!(language_hint("en").as_deref(), Some("en"));
        assert_eq!(language_hint("pt-BR").as_deref(), Some("pt"));
        assert_eq!(language_hint("fil-PH"), None);
        assert_eq!(language_hint(""), None);
    }

    #[test]
    fn provider_failures_are_spanish_problems_without_the_upstream_text() {
        use std::time::Duration;
        let cases = [
            (LlmError::Timeout, 504, "VANTIOS_TRANSCRIPTION_TIMEOUT"),
            (
                LlmError::Upstream { status: 500 },
                502,
                "VANTIOS_TRANSCRIPTION_FAILED",
            ),
            (
                LlmError::Malformed { reason: "x" },
                502,
                "VANTIOS_TRANSCRIPTION_FAILED",
            ),
            (LlmError::Unreachable, 502, "VANTIOS_TRANSCRIPTION_FAILED"),
            (LlmError::NotConfigured, 503, "VANTIOS_VOICE_UNAVAILABLE"),
        ];
        for (error, status, code) in cases {
            let e = transcription_error(&error);
            assert_eq!((e.status.as_u16(), e.code), (status, code), "{error:?}");
            assert!(e.detail.contains("voz"), "{}", e.detail);
        }
        let busy = transcription_error(&LlmError::RateLimited {
            retry_after: Some(Duration::from_secs(7)),
        });
        assert_eq!(busy.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(busy.retry_after, Some(7));
    }

    #[test]
    fn the_duration_of_a_note_is_bounded_by_the_setting() {
        assert_eq!(check_seconds(1, 90).unwrap(), 1);
        assert_eq!(check_seconds(90, 90).unwrap(), 90);
        assert!(check_seconds(0, 90).is_err());
        assert!(check_seconds(91, 90).is_err());
        assert_eq!(max_seconds(0), 1);
        assert_eq!(max_seconds(9_999), 600);
    }
}
