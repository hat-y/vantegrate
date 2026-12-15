//! External credentials (S12 of vantios-knowledge), Setup > Credenciales externas: the secrets a
//! CLIENT brings for services the platform calls on its behalf, per tenant, encrypted at rest and
//! write-only, like Salesforce's Named/External Credentials. OpenRouter is the first provider; with
//! one stored, EVERY AI call of that tenant uses it instead of the platform's `CHAT_OPENROUTER_KEY`
//! (VantiOS chat, playground, voice and query embeddings; chat summaries; the assistant runtime's
//! test chat) through [`openrouter_for`].
//!
//! `/api/v1/admin/external-credentials` needs the grant `tool.external-credentials:execute`
//! ([`TOOL_EXTERNAL_CREDENTIALS`]; 403 `FORBIDDEN`), re-read inside the transaction of a write. No
//! module licence: the credentials belong to the tenant.
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /` | 200 `{credentials: [{provider, label, configured, last4, validatedAt, updatedAt}]}`, one per supported provider | |
//! | `PUT /{provider}` `{secret, label?}` | 200 that provider's entry | 400 shape, 404 unknown provider, 422 `CREDENTIAL_INVALID` (the provider refused it; nothing is stored), 503 `CREDENTIALS_NOT_CONFIGURED` (no `CHANNEL_SECRETS_KEY`) or `UPSTREAM_NOT_CONFIGURED`, 502/504 when the provider cannot say |
//! | `DELETE /{provider}` | 200 the entry, `configured: false` | 404 unknown provider |
//!
//! The secret is write-only: no response, audit row or log line carries it, only its last four
//! characters. The same cipher and master key as the channel credentials seal it. It is decrypted per
//! request by [`openrouter_for`]. A credential that cannot be opened (the master key changed) is an
//! error, never a silent switch to the platform's key, which would bill the platform for the
//! tenant's traffic. The model catalogue and its prices are public data and keep using the
//! platform's configuration. Arconte's document reading is an n8n workflow with its own key: it does
//! not go through OpenRouter from here.
//!
//! Where a per-app model (Arconte vs Sellium) would plug in: the credential is chosen here, the
//! MODEL is chosen by each feature (`ai_tenant_settings.standard_model/light_model` for VantiOS,
//! the request's `model` for summaries and the assistant runtime). An app-specific override would be
//! a model choice next to those, read by the feature that builds its request, not part of this
//! resolver.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_outbound::{
    KeyCheck, MIN_API_KEY_LEN, OpenRouterClient, OpenRouterEmbedder, OpenRouterProvider,
    OpenRouterTranscriber, OutboundError, Secret,
};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::channel_integrations::CredentialsError;
use vantegrate_core_store::external_credentials::ExternalCredentialStatus;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::external_credentials::{
    EXTERNAL_PROVIDERS, ExternalCredentialDto, ExternalCredentialsDto, PROVIDER_OPENROUTER,
    TOOL_EXTERNAL_CREDENTIALS, default_label,
};
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType};

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal, iso};

const MAX_SECRET_BYTES: usize = 4096;
const MAX_LABEL_CHARS: usize = 80;
pub const CREDENTIAL_INVALID: &str = "CREDENTIAL_INVALID";
pub const CREDENTIALS_NOT_CONFIGURED: &str = "CREDENTIALS_NOT_CONFIGURED";
pub const CREDENTIAL_UNREADABLE: &str = "CREDENTIAL_UNREADABLE";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/{provider}", put(write).delete(remove))
}

/// The grant in these capabilities, or 403.
fn require_grant(caps: &CapabilitySet) -> Result<(), ApiError> {
    if caps.allows(
        ResourceType::Tool,
        TOOL_EXTERNAL_CREDENTIALS,
        Action::Execute,
    ) {
        Ok(())
    } else {
        Err(ApiError::forbidden(format!(
            "missing capability tool.{TOOL_EXTERNAL_CREDENTIALS}:execute"
        )))
    }
}

/// Asks the database again, inside the transaction that is about to write, whether the actor still
/// holds the grant: a revocation after the extractor ran must not let the write through.
async fn recheck_grant(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    require_grant(&caps)
}

fn dto(provider: &str, stored: Option<&ExternalCredentialStatus>) -> ExternalCredentialDto {
    ExternalCredentialDto {
        provider: provider.to_string(),
        label: stored.map_or_else(|| default_label(provider).to_string(), |s| s.label.clone()),
        configured: stored.is_some(),
        last4: stored.map(|s| s.last4.clone()),
        validated_at: stored.map(|s| iso(s.validated_at)),
        updated_at: stored.map(|s| iso(s.updated_at)),
    }
}

/// The supported provider named in the path, or 404.
fn provider_of(raw: &str) -> Result<&'static str, ApiError> {
    EXTERNAL_PROVIDERS
        .iter()
        .find(|p| **p == raw)
        .copied()
        .ok_or_else(ApiError::not_found)
}

async fn list(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<ExternalCredentialsDto>, ApiError> {
    principal.require(
        ResourceType::Tool,
        TOOL_EXTERNAL_CREDENTIALS,
        Action::Execute,
    )?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let stored = tx
        .external_credential_statuses()
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ExternalCredentialsDto {
        credentials: EXTERNAL_PROVIDERS
            .iter()
            .map(|p| dto(p, stored.iter().find(|s| s.provider == *p)))
            .collect(),
    }))
}

/// `{ "secret": "<value>", "label": "<name>"? }` and nothing else. Every complaint is generic:
/// nothing the caller sent is echoed back, not even inside a serde type error.
fn parse_request(body: &Bytes, provider: &str) -> Result<(String, String), ApiError> {
    let bad = |pointer: &str, detail: &str| {
        ApiError::validation(vec![FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        }])
    };
    let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(body) else {
        return Err(bad("", "El cuerpo debe ser un objeto JSON."));
    };
    if map.keys().any(|k| k != "secret" && k != "label") {
        return Err(bad("", "Solo se aceptan los campos secret y label."));
    }
    let Some(Value::String(secret)) = map.get("secret") else {
        return Err(bad(
            "/secret",
            "La credencial es obligatoria y debe ser texto.",
        ));
    };
    let secret = secret.trim();
    if secret.len() < MIN_API_KEY_LEN || secret.len() > MAX_SECRET_BYTES {
        return Err(bad(
            "/secret",
            &format!(
                "La credencial debe tener entre {MIN_API_KEY_LEN} y {MAX_SECRET_BYTES} caracteres."
            ),
        ));
    }
    if !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(bad(
            "/secret",
            "La credencial solo puede tener caracteres imprimibles, sin espacios.",
        ));
    }
    let label = match map.get("label") {
        None | Some(Value::Null) => default_label(provider).to_string(),
        Some(Value::String(l)) => {
            let l = l.trim();
            if l.is_empty()
                || l.chars().count() > MAX_LABEL_CHARS
                || l.chars().any(char::is_control)
            {
                return Err(bad(
                    "/label",
                    &format!("El nombre debe tener entre 1 y {MAX_LABEL_CHARS} caracteres."),
                ));
            }
            l.to_string()
        }
        Some(_) => return Err(bad("/label", "El nombre debe ser texto.")),
    };
    Ok((secret.to_string(), label))
}

/// Asks the provider whether it accepts `secret`; 422 when it refuses, the provider's own error
/// (502/503/504) when it cannot say. Nothing is stored before this passes.
async fn validate(state: &AppState, provider: &str, secret: &str) -> Result<(), ApiError> {
    match provider {
        PROVIDER_OPENROUTER => match state
            .outbound
            .check_openrouter_key(&Secret::new(secret))
            .await?
        {
            KeyCheck::Valid => Ok(()),
            KeyCheck::Rejected => Err(ApiError::unprocessable(
                CREDENTIAL_INVALID,
                "OpenRouter no aceptó esa clave. Revisá que esté completa y activa.",
                vec![FieldError {
                    pointer: "/secret".into(),
                    detail: "OpenRouter no aceptó esa clave.".into(),
                }],
            )),
        },
        _ => Err(ApiError::not_found()),
    }
}

async fn write(
    State(state): State<AppState>,
    principal: Principal,
    Path(provider): Path<String>,
    body: Bytes,
) -> Result<Json<ExternalCredentialDto>, ApiError> {
    principal.require(
        ResourceType::Tool,
        TOOL_EXTERNAL_CREDENTIALS,
        Action::Execute,
    )?;
    let provider = provider_of(&provider)?;
    let (secret, label) = parse_request(&body, provider)?;
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            CREDENTIALS_NOT_CONFIGURED,
            "Este servidor no puede guardar credenciales cifradas todavía. Pedile al equipo de Vantegrate que lo configure.",
        ));
    };
    validate(&state, provider, &secret).await?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    let status = tx
        .put_external_credential(&keys, provider, &label, &secret, actor)
        .await
        .map_err(|e| ApiError::internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(provider, Some(&status))))
}

async fn remove(
    State(state): State<AppState>,
    principal: Principal,
    Path(provider): Path<String>,
) -> Result<Json<ExternalCredentialDto>, ApiError> {
    principal.require(
        ResourceType::Tool,
        TOOL_EXTERNAL_CREDENTIALS,
        Action::Execute,
    )?;
    let provider = provider_of(&provider)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    tx.delete_external_credential(provider, actor)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(provider, None)))
}

// ---- Runtime: the resolver other features call -------------------------------------------------

fn unreadable() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        CREDENTIAL_UNREADABLE,
        "No se pudo leer la clave de OpenRouter de este cliente. Un administrador debe volver a cargarla.",
    )
}

/// The OpenRouter clients of one tenant for one request: built on the tenant's own credential when
/// it has one, on the platform's otherwise. Never logged; drop it with the request.
pub struct TenantOpenRouter<'a> {
    state: &'a AppState,
    key: Option<Secret>,
}

/// Resolves which OpenRouter key `tx`'s tenant uses (decrypting its own, if any). Errors only when
/// the tenant HAS a key that cannot be opened (503 `PROVIDER_CREDENTIAL_UNREADABLE`).
pub async fn openrouter_for<'a>(
    state: &'a AppState,
    tx: &mut TenantTx,
) -> Result<TenantOpenRouter<'a>, ApiError> {
    let key = tenant_key(state, tx).await?;
    Ok(TenantOpenRouter { state, key })
}

impl TenantOpenRouter<'_> {
    /// Whether the tenant's own key is the one in use.
    pub fn is_own_key(&self) -> bool {
        self.key.is_some()
    }

    /// The streaming chat provider; `None` = OpenRouter is not configured at all.
    pub fn llm_provider(&self) -> Option<OpenRouterProvider> {
        match &self.key {
            Some(k) => self.state.outbound.llm_provider_with_key(k).ok(),
            None => self.state.outbound.llm_provider().ok().cloned(),
        }
    }

    pub fn transcriber(&self) -> Option<OpenRouterTranscriber> {
        match &self.key {
            Some(k) => self.state.outbound.transcriber_with_key(k).ok(),
            None => self.state.outbound.transcriber().ok().cloned(),
        }
    }

    pub fn embedder(&self) -> Option<OpenRouterEmbedder> {
        match &self.key {
            Some(k) => self.state.outbound.embedder_with_key(k).ok(),
            None => self.state.outbound.embedder().ok().cloned(),
        }
    }

    /// The one-shot completion client (summaries, Arconte reading, assistant runtime).
    pub fn client(&self) -> Result<OpenRouterClient, OutboundError> {
        match &self.key {
            Some(k) => self.state.outbound.openrouter_with_key(k),
            None => self.state.outbound.openrouter().cloned(),
        }
    }
}

async fn tenant_key(state: &AppState, tx: &mut TenantTx) -> Result<Option<Secret>, ApiError> {
    let Some(keys) = state.config.channel_keys.as_deref() else {
        // Without the master key a stored secret cannot be opened; with none stored there is
        // nothing to open.
        let stored = tx
            .external_credential_statuses()
            .await
            .map_err(|e| internal(&e))?;
        return if stored.iter().any(|s| s.provider == PROVIDER_OPENROUTER) {
            Err(unreadable())
        } else {
            Ok(None)
        };
    };
    match tx.load_external_credential(keys, PROVIDER_OPENROUTER).await {
        Ok(key) => Ok(key.map(|k| Secret::new(k.expose()))),
        Err(CredentialsError::Secrets(_)) => {
            tracing::error!("tenant OpenRouter credential could not be opened");
            Err(unreadable())
        }
        Err(CredentialsError::Store(e)) => Err(internal(&e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(s: &str) -> Bytes {
        Bytes::from(s.to_string())
    }

    #[test]
    fn a_secret_is_one_printable_ascii_value_of_bounded_size_and_is_never_echoed() {
        let ok = parse_request(
            &body(r#"{"secret":"  sk-or-v1-0123456789abcdef  ","label":" Clave de Bravik "}"#),
            "openrouter",
        )
        .unwrap();
        assert_eq!(
            ok,
            ("sk-or-v1-0123456789abcdef".into(), "Clave de Bravik".into())
        );
        let default = parse_request(
            &body(r#"{"secret":"sk-or-v1-0123456789abcdef"}"#),
            "openrouter",
        )
        .unwrap();
        assert_eq!(default.1, "OpenRouter");
        let long = format!(r#"{{"secret":"{}"}}"#, "x".repeat(MAX_SECRET_BYTES + 1));
        let long_label = format!(
            r#"{{"secret":"sk-or-v1-0123456789abcdef","label":"{}"}}"#,
            "x".repeat(MAX_LABEL_CHARS + 1)
        );
        for bad in [
            r#"{"secret":"short"}"#,
            r#"{"secret":"has a space inside the key"}"#,
            r#"{"secret":"line\nbreak-in-the-key-value"}"#,
            r#"{"secret":"ünicode-not-allowed-in-keys"}"#,
            r#"{"secret":12345678901234567890123}"#,
            r#"{"secret":null}"#,
            r#"{}"#,
            r#"{"secret":"sk-or-v1-0123456789abcdef","other":1}"#,
            r#"{"secret":"sk-or-v1-0123456789abcdef","label":""}"#,
            r#"{"secret":"sk-or-v1-0123456789abcdef","label":7}"#,
            r#"[]"#,
            r#"nope"#,
            long.as_str(),
            long_label.as_str(),
        ] {
            let err = parse_request(&body(bad), "openrouter").unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
            assert!(
                !err.detail.contains("12345678901234567890123")
                    && err
                        .errors
                        .iter()
                        .all(|e| !e.detail.contains("12345678901234567890123")),
                "the secret is never echoed"
            );
        }
    }

    #[test]
    fn only_listed_providers_are_accepted() {
        assert_eq!(provider_of("openrouter").unwrap(), "openrouter");
        assert_eq!(
            provider_of("twilio").unwrap_err().status,
            StatusCode::NOT_FOUND
        );
    }
}
