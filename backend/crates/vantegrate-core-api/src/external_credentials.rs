//! External credentials (S12 of vantios-knowledge + migration 0073), Setup > Credenciales externas:
//! encrypted, write-only credentials a tenant stores for external services, like Salesforce's
//! Named/External Credentials.
//!
//! - `openrouter`: validated live against OpenRouter; every AI call of the tenant uses it through
//!   [`openrouter_for`].
//! - Any other valid identifier (`^[a-z0-9][a-z0-9_-]{0,47}$`): Bearer token, custom header API
//!   key, or Basic auth with optional base URL. Referenced strictly by identifier so secrets never
//!   enter LLM prompts or plaintext logs.
//!
//! A credential a channel line names cannot be removed nor stop being `bearer` (409
//! `CREDENTIAL_IN_USE`).
//!
//! `/api/v1/admin/external-credentials` requires `tool.external-credentials:execute`
//! ([`TOOL_EXTERNAL_CREDENTIALS`]; 403 `FORBIDDEN`), re-checked inside the write transaction.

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
    OpenRouterTranscriber, Outbound, OutboundError, Secret,
};
use vantegrate_core_store::channel_integrations::CredentialsError;
use vantegrate_core_store::external_credentials::{
    ExternalCredentialInput, ExternalCredentialStatus,
};
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::{StoreError, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::external_credentials::{
    AUTH_TYPE_BASIC, AUTH_TYPE_BEARER, AUTH_TYPE_HEADER, ExternalCredentialDto,
    ExternalCredentialsDto, OPENROUTER_BASE_URL, PROVIDER_OPENROUTER, SUPPORTED_AUTH_TYPES,
    TOOL_EXTERNAL_CREDENTIALS, default_label, is_channel_managed_key, is_valid_credential_key,
    is_valid_header_name,
};
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType};

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal, iso};

const MAX_SECRET_BYTES: usize = 4096;
const MIN_CUSTOM_SECRET_BYTES: usize = 4;
const MAX_LABEL_CHARS: usize = 80;
const MAX_USERNAME_CHARS: usize = 128;
const MAX_BASE_URL_CHARS: usize = 255;

pub const CREDENTIAL_INVALID: &str = "CREDENTIAL_INVALID";
pub const CREDENTIALS_NOT_CONFIGURED: &str = "CREDENTIALS_NOT_CONFIGURED";
pub const CREDENTIAL_UNREADABLE: &str = "CREDENTIAL_UNREADABLE";
pub const CREDENTIAL_IN_USE: &str = "CREDENTIAL_IN_USE";

const ALLOWED_FIELDS: [&str; 6] = [
    "secret",
    "label",
    "authType",
    "headerName",
    "username",
    "baseUrl",
];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/{provider}", put(write).delete(remove))
}

pub(crate) fn require_grant(caps: &CapabilitySet) -> Result<(), ApiError> {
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

pub(crate) async fn recheck_grant(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    require_grant(&caps)
}

fn dto_stored(status: &ExternalCredentialStatus) -> ExternalCredentialDto {
    ExternalCredentialDto {
        provider: status.provider.clone(),
        label: status.label.clone(),
        configured: true,
        auth_type: status.auth_type.clone(),
        header_name: status.header_name.clone(),
        username: status.username.clone(),
        base_url: status.base_url.clone(),
        last4: Some(status.last4.clone()),
        validated_at: status.validated_at.map(iso),
        updated_at: Some(iso(status.updated_at)),
    }
}

fn dto_removed(provider: &str) -> ExternalCredentialDto {
    let fallback = default_label(provider);
    ExternalCredentialDto {
        provider: provider.to_string(),
        label: if fallback.is_empty() {
            provider.to_string()
        } else {
            fallback.to_string()
        },
        configured: false,
        auth_type: AUTH_TYPE_BEARER.to_string(),
        header_name: None,
        username: None,
        base_url: (provider == PROVIDER_OPENROUTER).then(|| OPENROUTER_BASE_URL.to_string()),
        last4: None,
        validated_at: None,
        updated_at: None,
    }
}

fn validate_provider_key(raw: &str) -> Result<String, ApiError> {
    if is_valid_credential_key(raw) {
        Ok(raw.to_string())
    } else {
        Err(ApiError::validation(vec![FieldError {
            pointer: "/provider".into(),
            detail:
                "El identificador solo admite minúsculas, números, '_' o '-' (1 a 48 caracteres)."
                    .into(),
        }]))
    }
}

fn refuse_channel_managed(provider: &str) -> Result<(), ApiError> {
    if is_channel_managed_key(provider) {
        Err(ApiError::unprocessable(
            code::CREDENTIAL_MANAGED_BY_CHANNEL,
            "Esta credencial se administra desde la integración del canal; no se puede modificar acá.",
            vec![FieldError {
                pointer: "/provider".into(),
                detail: "Esta credencial se administra desde la integración del canal.".into(),
            }],
        ))
    } else {
        Ok(())
    }
}

fn is_valid_base_url(value: &str) -> bool {
    if !(8..=MAX_BASE_URL_CHARS).contains(&value.len())
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return false;
    }
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"));
    let Some(rest) = rest else {
        return false;
    };
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    !host.is_empty()
        && (host == "localhost"
            || (host.contains('.') && !host.starts_with('.') && !host.ends_with('.')))
}

#[derive(Debug, PartialEq, Eq)]
struct ParsedCredential {
    secret: String,
    label: String,
    auth_type: String,
    header_name: Option<String>,
    username: Option<String>,
    base_url: Option<String>,
}

/// Parses `{ secret, label?, authType?, headerName?, username?, baseUrl? }`.
/// Error details never echo back any secret value supplied by the caller.
fn parse_request(body: &Bytes, provider: &str) -> Result<ParsedCredential, ApiError> {
    let bad = |pointer: &str, detail: &str| {
        ApiError::validation(vec![FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        }])
    };
    let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(body) else {
        return Err(bad("", "El cuerpo debe ser un objeto JSON."));
    };
    if map.keys().any(|k| !ALLOWED_FIELDS.contains(&k.as_str())) {
        return Err(bad("", "El cuerpo contiene campos no permitidos."));
    }

    let is_openrouter = provider == PROVIDER_OPENROUTER;
    let min_secret_len = if is_openrouter {
        MIN_API_KEY_LEN
    } else {
        MIN_CUSTOM_SECRET_BYTES
    };

    let Some(Value::String(secret)) = map.get("secret") else {
        return Err(bad(
            "/secret",
            "La credencial es obligatoria y debe ser texto.",
        ));
    };
    let secret = secret.trim();
    if secret.len() < min_secret_len || secret.len() > MAX_SECRET_BYTES {
        return Err(bad(
            "/secret",
            &format!(
                "La credencial debe tener entre {min_secret_len} y {MAX_SECRET_BYTES} caracteres."
            ),
        ));
    }
    if !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(bad(
            "/secret",
            "La credencial solo puede tener caracteres imprimibles, sin espacios.",
        ));
    }

    let fallback_label = default_label(provider);
    let label = match map.get("label") {
        None | Some(Value::Null) => {
            if fallback_label.is_empty() {
                provider.to_string()
            } else {
                fallback_label.to_string()
            }
        }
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

    if is_openrouter {
        return Ok(ParsedCredential {
            secret: secret.to_string(),
            label,
            auth_type: AUTH_TYPE_BEARER.to_string(),
            header_name: None,
            username: None,
            base_url: Some(OPENROUTER_BASE_URL.to_string()),
        });
    }

    let auth_type = match map.get("authType") {
        None | Some(Value::Null) => AUTH_TYPE_BEARER.to_string(),
        Some(Value::String(v)) => {
            let trimmed = v.trim();
            if !SUPPORTED_AUTH_TYPES.contains(&trimmed) {
                return Err(bad(
                    "/authType",
                    "Tipo de autenticación inválido. Elegí bearer, header o basic.",
                ));
            }
            trimmed.to_string()
        }
        Some(_) => return Err(bad("/authType", "El tipo de autenticación debe ser texto.")),
    };

    let header_name = if auth_type == AUTH_TYPE_HEADER {
        match map.get("headerName") {
            Some(Value::String(h)) => {
                let h = h.trim();
                if !is_valid_header_name(h) {
                    return Err(bad(
                        "/headerName",
                        "Ingresá un nombre de header válido (ej. X-API-Key).",
                    ));
                }
                Some(h.to_string())
            }
            _ => {
                return Err(bad(
                    "/headerName",
                    "El nombre del header es obligatorio para este tipo de autenticación.",
                ));
            }
        }
    } else {
        None
    };

    let username = if auth_type == AUTH_TYPE_BASIC {
        match map.get("username") {
            Some(Value::String(u)) => {
                let u = u.trim();
                if u.is_empty()
                    || u.chars().count() > MAX_USERNAME_CHARS
                    || u.chars().any(char::is_control)
                {
                    return Err(bad(
                        "/username",
                        "Ingresá un usuario válido (hasta 128 caracteres).",
                    ));
                }
                Some(u.to_string())
            }
            _ => {
                return Err(bad(
                    "/username",
                    "El usuario es obligatorio para autenticación Basic.",
                ));
            }
        }
    } else {
        None
    };

    let base_url = match map.get("baseUrl") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if !is_valid_base_url(trimmed) {
                return Err(bad(
                    "/baseUrl",
                    "La URL base debe comenzar con https:// o http://.",
                ));
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => return Err(bad("/baseUrl", "La URL base debe ser texto.")),
    };

    Ok(ParsedCredential {
        secret: secret.to_string(),
        label,
        auth_type,
        header_name,
        username,
        base_url,
    })
}

async fn validate_openrouter(state: &AppState, secret: &str) -> Result<(), ApiError> {
    match state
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
    }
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
        credentials: stored.iter().map(dto_stored).collect(),
    }))
}

/// A channel line needs its credential to stay a `bearer` one.
async fn refuse_if_a_line_names(tx: &mut TenantTx, provider: &str) -> Result<(), ApiError> {
    tx.lock_channel_integrations()
        .await
        .map_err(|e| internal(&e))?;
    let lines = tx.list_channel_lines().await.map_err(|e| internal(&e))?;
    let named = lines.iter().any(|l| {
        [&l.access_token_credential, &l.app_secret_credential]
            .iter()
            .any(|c| c.as_deref() == Some(provider))
    });
    if named {
        return Err(ApiError::conflict(
            CREDENTIAL_IN_USE,
            "Un canal de WhatsApp usa esta credencial y necesita que siga siendo de tipo bearer. Cambiá la del canal antes.",
        ));
    }
    Ok(())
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
    let provider = validate_provider_key(&provider)?;
    refuse_channel_managed(&provider)?;
    let parsed = parse_request(&body, &provider)?;
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            CREDENTIALS_NOT_CONFIGURED,
            "Este servidor no puede guardar credenciales cifradas todavía.",
        ));
    };
    let is_openrouter = provider == PROVIDER_OPENROUTER;
    if is_openrouter {
        validate_openrouter(&state, &parsed.secret).await?;
    }
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    if parsed.auth_type != AUTH_TYPE_BEARER {
        refuse_if_a_line_names(&mut tx, &provider).await?;
    }
    let status = tx
        .put_external_credential_full(
            &keys,
            &ExternalCredentialInput {
                provider: &provider,
                label: &parsed.label,
                auth_type: &parsed.auth_type,
                header_name: parsed.header_name.as_deref(),
                username: parsed.username.as_deref(),
                base_url: parsed.base_url.as_deref(),
                secret: &parsed.secret,
                validated: is_openrouter,
            },
            actor,
        )
        .await
        .map_err(|e| ApiError::internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto_stored(&status)))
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
    let provider = validate_provider_key(&provider)?;
    refuse_channel_managed(&provider)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    tx.delete_external_credential(&provider, actor)
        .await
        .map_err(|e| match &e {
            StoreError::Db(db)
                if db
                    .as_database_error()
                    .is_some_and(|d| d.is_foreign_key_violation()) =>
            {
                ApiError::conflict(
                    CREDENTIAL_IN_USE,
                    "Un canal de WhatsApp usa esta credencial. Cambiá la del canal antes de quitarla.",
                )
            }
            _ => internal(&e),
        })?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto_removed(&provider)))
}

// ---- Runtime: the resolver other features call -------------------------------------------------

fn unreadable() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        CREDENTIAL_UNREADABLE,
        "No se pudo leer la clave de OpenRouter de esta organización. Un administrador debe volver a cargarla.",
    )
}

/// The OpenRouter clients of one tenant for one request: built on the tenant's own credential when
/// it has one, on the platform's otherwise. Never logged; drop it with the request.
pub struct TenantOpenRouter<'a> {
    state: &'a AppState,
    key: Option<Secret>,
}

/// Resolves which OpenRouter key `tx`'s tenant uses (decrypting its own, if any). Errors only when
/// the tenant HAS a key that cannot be opened (503 `CREDENTIAL_UNREADABLE`).
pub async fn openrouter_for<'a>(
    state: &'a AppState,
    tx: &mut TenantTx,
) -> Result<TenantOpenRouter<'a>, ApiError> {
    let key = tenant_key(state.config.channel_keys.as_deref(), tx).await?;
    Ok(TenantOpenRouter { state, key })
}

/// A completion client and whose account it spends: what to do about a failure depends on it.
#[derive(Clone)]
pub(crate) struct Payer {
    pub client: OpenRouterClient,
    /// The company's own credential; `false` is the platform's account.
    pub own: bool,
}

/// [`openrouter_for`]'s completion client for code that has no `AppState` (background jobs).
pub(crate) async fn openrouter_client_for(
    outbound: &Outbound,
    keys: Option<&SecretKeys>,
    tx: &mut TenantTx,
) -> Result<Payer, ApiError> {
    Ok(match tenant_key(keys, tx).await? {
        Some(key) => Payer {
            client: outbound.openrouter_with_key(&key)?,
            own: true,
        },
        None => Payer {
            client: outbound.openrouter()?.clone(),
            own: false,
        },
    })
}

/// The client that pays with the OpenRouter key stored as `provider`, and only with it: `None` when
/// there is none or it cannot be opened.
pub(crate) async fn payer_with(
    state: &AppState,
    tx: &mut TenantTx,
    provider: &str,
) -> Result<Option<Payer>, ApiError> {
    let Some(keys) = state.config.channel_keys.as_deref() else {
        return Ok(None);
    };
    match tx.load_external_credential(keys, provider).await {
        Ok(None) => Ok(None),
        Ok(Some(key)) => Ok(Some(Payer {
            client: state
                .outbound
                .openrouter_with_key(&Secret::new(key.expose()))?,
            own: true,
        })),
        Err(CredentialsError::Secrets(_)) => {
            tracing::error!(provider, "OpenRouter credential could not be opened");
            Ok(None)
        }
        Err(CredentialsError::Store(e)) => Err(internal(&e)),
    }
}

impl TenantOpenRouter<'_> {
    pub fn is_own_key(&self) -> bool {
        self.key.is_some()
    }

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

    pub(crate) fn payer(&self) -> Result<Payer, OutboundError> {
        Ok(Payer {
            client: self.client()?,
            own: self.is_own_key(),
        })
    }

    pub fn client(&self) -> Result<OpenRouterClient, OutboundError> {
        match &self.key {
            Some(k) => self.state.outbound.openrouter_with_key(k),
            None => self.state.outbound.openrouter().cloned(),
        }
    }
}

async fn tenant_key(
    keys: Option<&SecretKeys>,
    tx: &mut TenantTx,
) -> Result<Option<Secret>, ApiError> {
    let Some(keys) = keys else {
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
        assert_eq!(ok.secret, "sk-or-v1-0123456789abcdef");
        assert_eq!(ok.label, "Clave de Bravik");
        assert_eq!(ok.auth_type, AUTH_TYPE_BEARER);
        assert_eq!(ok.base_url.as_deref(), Some(OPENROUTER_BASE_URL));

        let default = parse_request(
            &body(r#"{"secret":"sk-or-v1-0123456789abcdef"}"#),
            "openrouter",
        )
        .unwrap();
        assert_eq!(default.label, "OpenRouter");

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
    fn custom_credentials_support_bearer_header_and_basic_with_strict_validation() {
        let header_cred = parse_request(
            &body(
                r#"{
                    "label": "Webhook Facturación n8n",
                    "authType": "header",
                    "headerName": "X-API-Key",
                    "baseUrl": "https://n8n.bravik.com.ar/webhook",
                    "secret": "n8n_secret_41e0"
                }"#,
            ),
            "n8n_facturas",
        )
        .unwrap();
        assert_eq!(header_cred.label, "Webhook Facturación n8n");
        assert_eq!(header_cred.auth_type, AUTH_TYPE_HEADER);
        assert_eq!(header_cred.header_name.as_deref(), Some("X-API-Key"));
        assert_eq!(
            header_cred.base_url.as_deref(),
            Some("https://n8n.bravik.com.ar/webhook")
        );

        let basic_cred = parse_request(
            &body(
                r#"{
                    "label": "ERP Legacy",
                    "authType": "basic",
                    "username": "api_bravik",
                    "secret": "pass_1234"
                }"#,
            ),
            "erp_legacy",
        )
        .unwrap();
        assert_eq!(basic_cred.auth_type, AUTH_TYPE_BASIC);
        assert_eq!(basic_cred.username.as_deref(), Some("api_bravik"));

        for bad in [
            r#"{"authType":"header","secret":"abcd1234"}"#,
            r#"{"authType":"header","headerName":"Host","secret":"abcd1234"}"#,
            r#"{"authType":"basic","secret":"abcd1234"}"#,
            r#"{"authType":"oauth","secret":"abcd1234"}"#,
            r#"{"baseUrl":"ftp://bad.example.com","secret":"abcd1234"}"#,
        ] {
            let err = parse_request(&body(bad), "erp_bravik").unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[test]
    fn provider_keys_validate_strictly() {
        assert_eq!(validate_provider_key("openrouter").unwrap(), "openrouter");
        assert_eq!(validate_provider_key("erp_bravik").unwrap(), "erp_bravik");
        assert_eq!(
            validate_provider_key("Invalid Key").unwrap_err().status,
            StatusCode::BAD_REQUEST
        );
    }
}
