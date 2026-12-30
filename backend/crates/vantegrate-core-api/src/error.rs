//! The one error type of the API. Handlers and middleware return [`ApiError`]; the outermost
//! middleware (`request_context`) renders it as RFC 9457 `application/problem+json`, adding
//! `instance` and `traceId`, so every error response — including router-generated 404/405 —
//! has the same shape.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use vantegrate_core_outbound::{OutboundError, Target};
use vantegrate_core_storage::StorageError;
use vantegrate_core_store::StoreError;
use vantegrate_core_types::FieldError;

/// Is a busy database anywhere among the causes?
fn busy(cause: &(dyn std::error::Error + 'static)) -> bool {
    let mut next = Some(cause);
    while let Some(error) = next {
        if let Some(store) = error.downcast_ref::<StoreError>() {
            return store.is_busy();
        }
        next = error.source();
    }
    false
}

/// Stable machine-readable codes (ADR-0001 D2 `code` extension).
pub mod code {
    pub const NOT_FOUND: &str = "NOT_FOUND";
    /// A lock or a connection was not had in time (503): try again in a moment.
    pub const BUSY: &str = "BUSY";
    /// Missing, malformed, expired or foreign-tenant credentials (TS `UNAUTHORIZED`).
    pub const UNAUTHORIZED: &str = "UNAUTHORIZED";
    /// Body failed validation (TS `VALIDATION_ERROR`).
    pub const VALIDATION_ERROR: &str = "VALIDATION_ERROR";
    /// The user still holds a temporary password (S29): change it at `POST /auth/password`.
    pub const PASSWORD_CHANGE_REQUIRED: &str = "PASSWORD_CHANGE_REQUIRED";
    /// Authenticated, but not allowed (TS `FORBIDDEN`).
    pub const FORBIDDEN: &str = "FORBIDDEN";
    /// The resource already exists (TS `CONFLICT`).
    pub const CONFLICT: &str = "CONFLICT";
    /// `register` named a role that does not exist (TS `UNKNOWN_ROLE`).
    pub const UNKNOWN_ROLE: &str = "UNKNOWN_ROLE";
    /// A role key (path or body) names no role of the tenant (TS `ROLE_NOT_FOUND`).
    pub const ROLE_NOT_FOUND: &str = "ROLE_NOT_FOUND";
    /// A role cannot be its own parent (TS `SELF_PARENT`).
    pub const SELF_PARENT: &str = "SELF_PARENT";
    /// The new parent is a descendant of the role (TS `CYCLE_DETECTED`).
    pub const CYCLE_DETECTED: &str = "CYCLE_DETECTED";
    /// The role still has child roles; move or delete them first.
    pub const ROLE_HAS_CHILDREN: &str = "ROLE_HAS_CHILDREN";
    /// Users are still assigned to the role.
    pub const ROLE_HAS_USERS: &str = "ROLE_HAS_USERS";
    /// A permission set key (path or body) names no set of the tenant (TS `PERMISSION_SET_NOT_FOUND`).
    pub const PERMISSION_SET_NOT_FOUND: &str = "PERMISSION_SET_NOT_FOUND";
    /// The write would leave the tenant without an active user holding `setup:manage` (S26).
    pub const LAST_SETUP_MANAGER: &str = "LAST_SETUP_MANAGER";
    /// The tests of the Laboratory reached their monthly cap (Laboratorio → Ajustes).
    pub const LAB_CAP_REACHED: &str = "LAB_CAP_REACHED";
    /// Another test of the Laboratory is running for the company.
    pub const LAB_BUSY: &str = "LAB_BUSY";
    /// A live case of the Laboratory already holds this exact file.
    pub const LAB_CASE_DUPLICATE: &str = "LAB_CASE_DUPLICATE";
    /// The company has as many cases as it may keep.
    pub const LAB_CASES_FULL: &str = "LAB_CASES_FULL";
    /// Somebody changed the case since it was shown.
    pub const LAB_CASE_CHANGED: &str = "LAB_CASE_CHANGED";
    /// The key chosen to pay the tests of the Laboratory is gone or cannot be opened.
    pub const LAB_KEY_UNAVAILABLE: &str = "LAB_KEY_UNAVAILABLE";
    /// The company already has a test of the Laboratory running.
    pub const LAB_TEST_RUNNING: &str = "LAB_TEST_RUNNING";
    /// There is no case in the group a test was asked over.
    pub const LAB_NO_CASES: &str = "LAB_NO_CASES";
    /// Somebody already confirmed this case to review.
    pub const LAB_REVIEW_DONE: &str = "LAB_REVIEW_DONE";
    /// The case to review is still being read.
    pub const LAB_REVIEW_READING: &str = "LAB_REVIEW_READING";
    /// The case to review already has its reading: it is never paid twice.
    pub const LAB_REVIEW_READ: &str = "LAB_REVIEW_READ";
    /// Another live version of the reading rules of the company has that name.
    pub const LAB_INSTRUCTIONS_NAME_TAKEN: &str = "LAB_INSTRUCTIONS_NAME_TAKEN";
    /// The version of the reading rules changed since it was read.
    pub const LAB_INSTRUCTIONS_CHANGED: &str = "LAB_INSTRUCTIONS_CHANGED";
    /// The version of the reading rules Arconte reads with cannot be deleted.
    pub const LAB_INSTRUCTIONS_IN_USE: &str = "LAB_INSTRUCTIONS_IN_USE";
    /// Why a test does not allow publishing what it tried, one code per reason (L10a, S67).
    pub const LAB_PUBLISH_NOT_FINISHED: &str = "LAB_PUBLISH_NOT_FINISHED";
    pub const LAB_PUBLISH_MODELS_TEST: &str = "LAB_PUBLISH_MODELS_TEST";
    pub const LAB_PUBLISH_NOT_RESERVED: &str = "LAB_PUBLISH_NOT_RESERVED";
    pub const LAB_PUBLISH_NOT_BETTER: &str = "LAB_PUBLISH_NOT_BETTER";
    pub const LAB_PUBLISH_VERSION_DELETED: &str = "LAB_PUBLISH_VERSION_DELETED";
    pub const LAB_PUBLISH_VERSION_CHANGED: &str = "LAB_PUBLISH_VERSION_CHANGED";
    pub const LAB_PUBLISH_RULES_CHANGED: &str = "LAB_PUBLISH_RULES_CHANGED";
    pub const LAB_PUBLISH_MODEL_CHANGED: &str = "LAB_PUBLISH_MODEL_CHANGED";
    /// The write would hand out a tool only Vantegrate's people give (`PLATFORM_TOOLS`), or take
    /// over the account of a person who holds it, and the caller does not hold it.
    pub const PLATFORM_PERMISSION: &str = "PLATFORM_PERMISSION";
    /// The set is declared `managed = true` in deploy/tenants/<slug>.toml: its grants cannot be
    /// edited and it cannot be deleted from Setup.
    pub const PERMISSION_SET_MANAGED: &str = "PERMISSION_SET_MANAGED";
    /// An administrator tried to deactivate their own account (user-admin S4).
    pub const CANNOT_DEACTIVATE_SELF: &str = "CANNOT_DEACTIVATE_SELF";
    /// A set with that key already exists (TS `DUPLICATE_PERMISSION_SET`).
    pub const DUPLICATE_PERMISSION_SET: &str = "DUPLICATE_PERMISSION_SET";
    /// A grant string is well formed but names no valid resource/action (TS `UNKNOWN_PERMISSION`).
    pub const UNKNOWN_PERMISSION: &str = "UNKNOWN_PERMISSION";
    /// An assignment expiration at or before now (TS `EXPIRATION_IN_PAST`).
    pub const EXPIRATION_IN_PAST: &str = "EXPIRATION_IN_PAST";
    /// The user does not hold that set (TS `GRANT_NOT_FOUND`).
    pub const GRANT_NOT_FOUND: &str = "GRANT_NOT_FOUND";
    /// A user id names no user of the tenant.
    pub const USER_NOT_FOUND: &str = "USER_NOT_FOUND";
    /// A group key names no group of the tenant (TS `GROUP_NOT_FOUND`).
    pub const GROUP_NOT_FOUND: &str = "GROUP_NOT_FOUND";
    /// A component set key names no set of the tenant (TS `SET_NOT_FOUND`).
    pub const SET_NOT_FOUND: &str = "SET_NOT_FOUND";
    /// A group with that key already exists (TS `DUPLICATE_GROUP`).
    pub const DUPLICATE_GROUP: &str = "DUPLICATE_GROUP";
    /// A muting set key names no muting set of the tenant (TS `MUTING_SET_NOT_FOUND`).
    pub const MUTING_SET_NOT_FOUND: &str = "MUTING_SET_NOT_FOUND";
    /// A muting set with that key already exists (TS `DUPLICATE_MUTING_SET`).
    pub const DUPLICATE_MUTING_SET: &str = "DUPLICATE_MUTING_SET";
    /// The group already has its one muting set (S25, ADR-0001 D27).
    pub const GROUP_HAS_MUTING_SET: &str = "GROUP_HAS_MUTING_SET";
    /// A muted permission is not granted by the group's component sets (TS `MUTED_KEY_NOT_IN_GROUP`).
    pub const MUTED_KEY_NOT_IN_GROUP: &str = "MUTED_KEY_NOT_IN_GROUP";
    /// `GET /api/v1/arconte/runs/{runId}`: unknown, foreign or another tenant's run (TS code kept).
    pub const ARCONTE_RUN_NOT_FOUND: &str = "ARCONTE_RUN_NOT_FOUND";
    /// The tenant is not licensed for the module (T35, ADR-0001 D41): 403 on a module route, 422
    /// when an admin write names a module the tenant lacks.
    pub const MODULE_NOT_LICENSED: &str = "MODULE_NOT_LICENSED";
    /// Assistant runtime (T43, ADR-0001 D61): only drafts are edited or published.
    pub const CONFIG_NOT_EDITABLE: &str = "CONFIG_NOT_EDITABLE";
    /// `chat-test-real` for a bot without a published config.
    pub const CONFIG_NOT_PUBLISHED: &str = "CONFIG_NOT_PUBLISHED";
    /// A template placeholder that is unknown or (preview) has no value: 422.
    pub const UNRESOLVED_PLACEHOLDER: &str = "UNRESOLVED_PLACEHOLDER";
    /// No conversation with that id in the tenant (chat console, ADR-0001 D54).
    pub const CONVERSATION_NOT_FOUND: &str = "CONVERSATION_NOT_FOUND";
    /// The conversation is closed: it cannot be taken or answered.
    pub const CONVERSATION_CLOSED: &str = "CONVERSATION_CLOSED";
    /// The conversation's channel is receive-only (email): it cannot be answered.
    pub const CHANNEL_READ_ONLY: &str = "CHANNEL_READ_ONLY";
    /// The contact is blocked: inbound messages are dropped and replies are refused.
    pub const CONTACT_BLOCKED: &str = "CONTACT_BLOCKED";
    /// No Customer record matches this conversation's phone.
    pub const CUSTOMER_NOT_FOUND: &str = "CUSTOMER_NOT_FOUND";
    /// Closing a conversation that is already closed.
    pub const CONVERSATION_ALREADY_CLOSED: &str = "CONVERSATION_ALREADY_CLOSED";
    /// Reopening a conversation that is not closed.
    pub const CONVERSATION_NOT_CLOSED: &str = "CONVERSATION_NOT_CLOSED";
    /// Discarding a request for a person when none is pending.
    pub const NO_INTERVENTION_PENDING: &str = "NO_INTERVENTION_PENDING";
    /// No message with that id in the conversation (or it has nothing to deliver).
    pub const MESSAGE_NOT_FOUND: &str = "MESSAGE_NOT_FOUND";
    /// Only a failed or dead outgoing message can be retried (T66, ADR-0001 D56).
    pub const MESSAGE_NOT_RETRYABLE: &str = "MESSAGE_NOT_RETRYABLE";
    /// Meta refused the message with 131047: the 24 h customer-service window is closed.
    pub const OUTSIDE_MESSAGING_WINDOW: &str = "OUTSIDE_MESSAGING_WINDOW";
    /// More than 24 h since the last activity: it cannot be taken or answered.
    pub const CONVERSATION_NOT_LIVE: &str = "CONVERSATION_NOT_LIVE";
    /// Taking control of a conversation a human already controls.
    pub const HUMAN_CONTROL_ALREADY_TAKEN: &str = "HUMAN_CONTROL_ALREADY_TAKEN";
    /// Returning control of a conversation the agent already controls.
    pub const HUMAN_CONTROL_NOT_TAKEN: &str = "HUMAN_CONTROL_NOT_TAKEN";
    /// An operator message needs the conversation under human control.
    pub const HUMAN_CONTROL_REQUIRED: &str = "HUMAN_CONTROL_REQUIRED";
    /// No chat folder with that id in the tenant.
    pub const FOLDER_NOT_FOUND: &str = "FOLDER_NOT_FOUND";
    /// The target folder is archived.
    pub const FOLDER_ARCHIVED: &str = "FOLDER_ARCHIVED";
    /// A folder key is already taken in the tenant (TS `DUPLICATE_FOLDER_KEY`, T62).
    pub const DUPLICATE_FOLDER_KEY: &str = "DUPLICATE_FOLDER_KEY";
    /// No chat folder rule with that id in the tenant (T62).
    pub const FOLDER_RULE_NOT_FOUND: &str = "FOLDER_RULE_NOT_FOUND";
    /// The user was saved but the email with their link could not be sent (503): the mailer is
    /// not configured or the SMTP server refused (user-onboarding S3).
    pub const EMAIL_NOT_SENT: &str = "EMAIL_NOT_SENT";
    /// A new password passed the length rule but its strength is below «Media» (400; `errors`
    /// carries `level:N` and one `hint:<code>` per hint; user-onboarding S6).
    pub const PASSWORD_TOO_WEAK: &str = "PASSWORD_TOO_WEAK";
    /// A password link is unknown, already used, replaced, of another tenant or of an inactive
    /// user (410; deliberately one answer for all of them).
    pub const LINK_INVALID: &str = "LINK_INVALID";
    /// A password link is past its expiry (410).
    pub const LINK_EXPIRED: &str = "LINK_EXPIRED";
    /// The email another person of the organization already has (409; email change, user-admin S2).
    pub const EMAIL_IN_USE: &str = "EMAIL_IN_USE";
    /// The user to assign is inactive.
    pub const USER_INACTIVE: &str = "USER_INACTIVE";
    /// An app slug is already taken (navigation admin, ADR-0001 D40).
    pub const DUPLICATE_APP: &str = "DUPLICATE_APP";
    /// The provider line already exists for this tenant, or belongs to another one (T69).
    pub const DUPLICATE_CHANNEL_LINE: &str = "DUPLICATE_CHANNEL_LINE";
    /// No channel line with that id in the tenant (T69).
    pub const CHANNEL_LINE_NOT_FOUND: &str = "CHANNEL_LINE_NOT_FOUND";
    /// The server has no master key for channel credentials (T69, 503).
    pub const INTEGRATIONS_NOT_CONFIGURED: &str = "INTEGRATIONS_NOT_CONFIGURED";
    /// A tab slug is already taken inside the app.
    pub const DUPLICATE_TAB: &str = "DUPLICATE_TAB";
    /// An app slug (path) names no app of the tenant.
    pub const APP_NOT_FOUND: &str = "APP_NOT_FOUND";
    /// A tab slug (path) names no tab of the app.
    pub const TAB_NOT_FOUND: &str = "TAB_NOT_FOUND";
    /// `objectApiName` names no object of the tenant, or an inactive one (422).
    pub const INVALID_OBJECT: &str = "INVALID_OBJECT";
    /// A reorder list is not exactly the current set of slugs (422).
    pub const INVALID_ORDER: &str = "INVALID_ORDER";
    /// Too many login attempts (ADR-0001 D15); the response carries `Retry-After`.
    pub const RATE_LIMITED: &str = "RATE_LIMITED";
    /// `/api/v1/arconte/documents/{id}`: unknown, deleted or another tenant's document.
    pub const ARCONTE_DOCUMENT_NOT_FOUND: &str = "ARCONTE_DOCUMENT_NOT_FOUND";
    /// The document's status does not allow the action (edit, approve, reprocess).
    pub const ARCONTE_INVALID_STATE: &str = "ARCONTE_INVALID_STATE";
    /// The tenant switched the Arconte feature off (Setup › Arconte): 409.
    pub const ARCONTE_FEATURE_OFF: &str = "ARCONTE_FEATURE_OFF";
    /// Approval refused: the stored validation has an ERROR.
    pub const ARCONTE_VALIDATION_ERRORS: &str = "ARCONTE_VALIDATION_ERRORS";
    /// Export with no approved document to take.
    pub const ARCONTE_NOTHING_TO_EXPORT: &str = "ARCONTE_NOTHING_TO_EXPORT";
    /// `/api/v1/admin/email-mailboxes/{id}`: unknown or another tenant's mailbox.
    pub const EMAIL_MAILBOX_NOT_FOUND: &str = "EMAIL_MAILBOX_NOT_FOUND";
    /// A mailbox key is already taken in the tenant (409).
    pub const EMAIL_MAILBOX_KEY_TAKEN: &str = "EMAIL_MAILBOX_KEY_TAKEN";
    /// An own address already belongs to a mailbox (409); never says whose.
    pub const EMAIL_ADDRESS_TAKEN: &str = "EMAIL_ADDRESS_TAKEN";
    /// IMAP reading asked to be tested before it has a server and a credential.
    pub const EMAIL_IMAP_NOT_CONFIGURED: &str = "EMAIL_IMAP_NOT_CONFIGURED";
    /// "Probar conexión" failed; the detail is a generic message, never the server's text.
    pub const EMAIL_IMAP_TEST_FAILED: &str = "EMAIL_IMAP_TEST_FAILED";
    /// The n8n provider gate refused the call (ADR-0001 D42): bad, missing or stale credentials.
    pub const PROVIDER_UNAUTHORIZED: &str = "PROVIDER_UNAUTHORIZED";
    /// A generic external-credentials write or delete named a key a channel integration owns (422).
    pub const CREDENTIAL_MANAGED_BY_CHANNEL: &str = "CREDENTIAL_MANAGED_BY_CHANNEL";
    pub const METHOD_NOT_ALLOWED: &str = "METHOD_NOT_ALLOWED";
    /// Host has no known, active tenant subdomain (unknown, inactive, or no subdomain at all —
    /// deliberately indistinguishable to the caller).
    pub const TENANT_NOT_FOUND: &str = "TENANT_NOT_FOUND";
    pub const NOT_READY: &str = "NOT_READY";
    pub const INTERNAL_ERROR: &str = "INTERNAL_ERROR";
    pub const REQUEST_TIMEOUT: &str = "REQUEST_TIMEOUT";
    pub const PAYLOAD_TOO_LARGE: &str = "PAYLOAD_TOO_LARGE";
    pub const REQUEST_HEADER_FIELDS_TOO_LARGE: &str = "REQUEST_HEADER_FIELDS_TOO_LARGE";
}

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub detail: String,
    pub errors: Vec<FieldError>,
    /// Seconds for the `Retry-After` header (429 only).
    pub retry_after: Option<u64>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            code,
            detail: detail.into(),
            errors: Vec::new(),
            retry_after: None,
        }
    }

    pub fn not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            code::NOT_FOUND,
            "No se encontró el recurso",
        )
    }

    pub fn tenant_not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            code::TENANT_NOT_FOUND,
            "No hay una empresa activa para este dominio",
        )
    }

    pub fn bad_request(code: &'static str, detail: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, detail)
    }

    pub fn role_not_found(key: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            code::ROLE_NOT_FOUND,
            format!("No se encontró el rol '{key}'"),
        )
    }

    pub fn permission_set_not_found(key: &str) -> Self {
        let shown: String = key.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::PERMISSION_SET_NOT_FOUND,
            format!("No se encontró el conjunto de permisos '{shown}'"),
        )
    }

    pub fn group_not_found(key: &str) -> Self {
        let shown: String = key.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::GROUP_NOT_FOUND,
            format!("No se encontró el grupo de conjuntos de permisos '{shown}'"),
        )
    }

    pub fn muting_set_not_found(key: &str) -> Self {
        let shown: String = key.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::MUTING_SET_NOT_FOUND,
            format!("No se encontró el conjunto de silenciado '{shown}'"),
        )
    }

    pub fn set_not_found(key: &str) -> Self {
        let shown: String = key.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::SET_NOT_FOUND,
            format!("No se encontró el conjunto de permisos '{shown}'"),
        )
    }

    /// 403 `MODULE_NOT_LICENSED`: the route belongs to a module the tenant has no licence for.
    pub fn module_not_licensed(key: &str) -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            code::MODULE_NOT_LICENSED,
            format!("El módulo '{key}' no está habilitado para esta empresa"),
        )
    }

    pub fn app_not_found(slug: &str) -> Self {
        let shown: String = slug.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::APP_NOT_FOUND,
            format!("No se encontró la aplicación '{shown}'"),
        )
    }

    pub fn tab_not_found(slug: &str) -> Self {
        let shown: String = slug.chars().filter(|c| !c.is_control()).take(80).collect();
        Self::new(
            StatusCode::NOT_FOUND,
            code::TAB_NOT_FOUND,
            format!("No se encontró la pestaña '{shown}'"),
        )
    }

    /// 422 with one entry per offending member.
    pub fn unprocessable(
        code: &'static str,
        detail: impl Into<String>,
        errors: Vec<FieldError>,
    ) -> Self {
        let mut e = Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, detail);
        e.errors = errors;
        e
    }

    pub fn user_not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            code::USER_NOT_FOUND,
            "No se encontró el usuario",
        )
    }

    /// 409 `CANNOT_DEACTIVATE_SELF` (user-admin S4).
    pub fn cannot_deactivate_self() -> Self {
        Self::conflict(
            code::CANNOT_DEACTIVATE_SELF,
            "No puedes desactivar tu propia cuenta",
        )
    }

    pub fn unauthorized(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, code::UNAUTHORIZED, detail)
    }

    /// 401 `PROVIDER_UNAUTHORIZED`; the reason is logged, never sent.
    pub fn provider_unauthorized() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            code::PROVIDER_UNAUTHORIZED,
            "Credenciales de proveedor inválidas o ausentes",
        )
    }

    /// 400 for a route that needs the n8n agent identity (TS `orders.routes.ts:47`).
    pub fn missing_agent_user() -> Self {
        Self::bad_agent_user("Missing or invalid X-Agent-Session-User header")
    }

    pub(crate) fn bad_agent_user(detail: &'static str) -> Self {
        let mut e = Self::new(StatusCode::BAD_REQUEST, code::VALIDATION_ERROR, detail);
        e.errors = vec![FieldError {
            pointer: "/headers/x-agent-session-user".into(),
            detail: "must be a UUID".into(),
        }];
        e
    }

    /// 403 `PASSWORD_CHANGE_REQUIRED` (S29).
    pub fn password_change_required() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            code::PASSWORD_CHANGE_REQUIRED,
            "Tenés una contraseña temporal: cambiala antes de continuar (POST /api/v1/auth/password)",
        )
    }

    pub fn forbidden(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, code::FORBIDDEN, detail)
    }

    /// 403 `PLATFORM_PERMISSION`.
    pub fn platform_permission() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            code::PLATFORM_PERMISSION,
            "Ese acceso lo administra el equipo de Vantegrate",
        )
    }

    pub fn conflict(code: &'static str, detail: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, code, detail)
    }

    /// 429 `RATE_LIMITED` with `Retry-After: <secs>`.
    pub fn rate_limited(retry_after_secs: u64) -> Self {
        let mut e = Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            code::RATE_LIMITED,
            "Demasiados intentos de inicio de sesión; intentá de nuevo más tarde",
        );
        e.retry_after = Some(retry_after_secs);
        e
    }

    /// 429 `RATE_LIMITED` with `Retry-After: <secs>` and a caller-chosen detail.
    pub fn rate_limited_with(detail: impl Into<String>, retry_after_secs: u64) -> Self {
        let mut e = Self::new(StatusCode::TOO_MANY_REQUESTS, code::RATE_LIMITED, detail);
        e.retry_after = Some(retry_after_secs);
        e
    }

    /// 400 `VALIDATION_ERROR` with one entry per offending member.
    pub fn validation(errors: Vec<FieldError>) -> Self {
        let mut e = Self::new(
            StatusCode::BAD_REQUEST,
            code::VALIDATION_ERROR,
            "Revisá los datos ingresados",
        );
        e.errors = errors;
        e
    }

    /// 400 `PASSWORD_TOO_WEAK` for a new password: `errors` holds a `level:<0..4>` entry and one
    /// `hint:<code>` entry per machine hint, all at `/newPassword`.
    pub fn password_too_weak(strength: &vantegrate_core_auth::Strength) -> Self {
        let entry = |detail: String| FieldError {
            pointer: "/newPassword".into(),
            detail,
        };
        let mut e = Self::new(
            StatusCode::BAD_REQUEST,
            code::PASSWORD_TOO_WEAK,
            "La contraseña es demasiado débil",
        );
        e.errors = std::iter::once(entry(format!("level:{}", strength.level)))
            .chain(strength.hints.iter().map(|h| entry(format!("hint:{h}"))))
            .collect();
        e
    }

    pub fn not_ready(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, code::NOT_READY, detail)
    }

    /// Logs the cause; the client only sees a generic detail.
    pub fn internal(cause: &(dyn std::error::Error + 'static)) -> Self {
        if busy(cause) {
            tracing::warn!(error = %cause, "busy");
            return Self::busy();
        }
        tracing::error!(error = %cause, "internal error");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            code::INTERNAL_ERROR,
            "Error interno del servidor",
        )
    }

    /// 503: somebody else's write is in the way; nothing was done.
    pub fn busy() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            code::BUSY,
            "Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos.",
        )
    }

    /// Error for a bare status produced outside our handlers (router 405, panic guard, ...).
    pub fn from_status(status: StatusCode) -> Self {
        let (code, detail) = match status {
            StatusCode::NOT_FOUND => (code::NOT_FOUND, "No se encontró el recurso"),
            StatusCode::METHOD_NOT_ALLOWED => (code::METHOD_NOT_ALLOWED, "Método no permitido"),
            StatusCode::REQUEST_TIMEOUT => (code::REQUEST_TIMEOUT, "La solicitud tardó demasiado"),
            StatusCode::PAYLOAD_TOO_LARGE => (
                code::PAYLOAD_TOO_LARGE,
                "El cuerpo de la solicitud es demasiado grande",
            ),
            StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE => (
                code::REQUEST_HEADER_FIELDS_TOO_LARGE,
                "Los encabezados de la solicitud son demasiado grandes",
            ),
            s if s.is_server_error() => (code::INTERNAL_ERROR, "Error interno del servidor"),
            _ => ("BAD_REQUEST", "No se pudo procesar la solicitud"),
        };
        Self::new(status, code, detail)
    }
}

/// What a person is told about a failed outbound call; the cause is logged, never sent.
/// `N8n` is told as document reading; the chat workflow overrides it.
pub(crate) fn outbound_detail(e: &OutboundError) -> &'static str {
    use OutboundError as E;
    let target = match e {
        E::NotConfigured(target) | E::Timeout(target) | E::Unreachable(target) => *target,
        E::Status { target, .. }
        | E::ResponseTooLarge { target, .. }
        | E::Malformed { target, .. } => *target,
    };
    match (target, e) {
        (Target::N8n, E::NotConfigured(_)) => "La lectura de documentos no está configurada.",
        (Target::N8n, E::Timeout(_)) => {
            "La lectura tardó demasiado en responder. Probá volver a procesar el documento."
        }
        (Target::N8n, E::Malformed { .. }) => "La respuesta del servicio de lectura no es válida.",
        (Target::N8n, _) => {
            "No se pudo conectar con el servicio de lectura. Probá volver a procesar el documento."
        }
        (Target::OpenRouter, E::NotConfigured(_)) => {
            "El servicio de inteligencia artificial no está configurado."
        }
        (Target::OpenRouter, E::Timeout(_)) => {
            "El servicio de inteligencia artificial tardó demasiado en responder. Probá de nuevo."
        }
        (Target::OpenRouter, E::Malformed { .. }) => {
            "El servicio de inteligencia artificial devolvió una respuesta que no es válida. Probá de nuevo."
        }
        (Target::OpenRouter, _) => {
            "No se pudo completar el pedido al servicio de inteligencia artificial. Probá de nuevo."
        }
        (Target::Meta, E::NotConfigured(_)) => "La integración de WhatsApp no está configurada.",
        (Target::Meta, E::Timeout(_)) => "WhatsApp tardó demasiado en responder. Probá de nuevo.",
        (Target::Meta, E::Malformed { .. }) => {
            "WhatsApp devolvió una respuesta que no es válida. Probá de nuevo."
        }
        (Target::Meta, _) => "No se pudo conectar con WhatsApp. Probá de nuevo.",
    }
}

fn storage_detail(e: &StorageError) -> &'static str {
    match e {
        StorageError::NotConfigured => "El almacenamiento de archivos no está configurado.",
        StorageError::TooLarge { .. } => "El archivo supera el tamaño máximo permitido.",
        StorageError::ContentTypeNotAllowed => "Ese tipo de archivo no está permitido.",
        StorageError::NotFound => "No se encontró el archivo.",
        StorageError::InvalidKey | StorageError::InvalidExpiry => "No se pudo acceder al archivo.",
        StorageError::Upstream(_) => {
            "No se pudo acceder al almacenamiento de archivos. Probá de nuevo."
        }
    }
}

/// 502 `UPSTREAM_ERROR` / `UPSTREAM_MALFORMED`, 504 `UPSTREAM_TIMEOUT`, 503
/// `UPSTREAM_NOT_CONFIGURED` (ADR-0001 D42).
impl From<OutboundError> for ApiError {
    fn from(e: OutboundError) -> Self {
        tracing::warn!(error = %e, "outbound call failed");
        let status = StatusCode::from_u16(e.http_status()).unwrap_or(StatusCode::BAD_GATEWAY);
        Self::new(status, e.code(), outbound_detail(&e))
    }
}

/// 503 `STORAGE_NOT_CONFIGURED`, 502 `STORAGE_ERROR`, 413 `STORAGE_OBJECT_TOO_LARGE`, 415
/// `STORAGE_CONTENT_TYPE_NOT_ALLOWED`, 404 `STORAGE_OBJECT_NOT_FOUND`, 400 `STORAGE_INVALID_KEY` /
/// `STORAGE_INVALID_EXPIRY` (ADR-0001 D43).
impl From<StorageError> for ApiError {
    fn from(e: StorageError) -> Self {
        tracing::warn!(error = %e, "storage call failed");
        let status = StatusCode::from_u16(e.http_status()).unwrap_or(StatusCode::BAD_GATEWAY);
        Self::new(status, e.code(), storage_detail(&e))
    }
}

impl IntoResponse for ApiError {
    /// An empty response carrying the error as an extension; `request_context` renders it.
    fn into_response(self) -> Response {
        let mut res = self.status.into_response();
        if let Some(secs) = self.retry_after {
            res.headers_mut()
                .insert(axum::http::header::RETRY_AFTER, secs.into());
        }
        res.extensions_mut().insert(self);
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check<E: std::fmt::Debug>(cause: &E, api: ApiError, status: u16, code: &str, detail: &str) {
        assert_eq!(
            (api.status.as_u16(), api.code, api.detail.as_str()),
            (status, code, detail),
            "{cause:?}"
        );
        for internal in ["n8n", "OpenRouter", "Meta", "HTTP", "object", "provider"] {
            assert!(!api.detail.contains(internal), "{cause:?}: {}", api.detail);
        }
    }

    #[test]
    fn outbound_errors_answer_spanish_with_the_same_status_and_code() {
        const AI: &str = "El servicio de inteligencia artificial";
        for target in [Target::N8n, Target::OpenRouter, Target::Meta] {
            let [off, slow, down, bad] = match target {
                Target::N8n => [
                    "La lectura de documentos no está configurada.".to_string(),
                    "La lectura tardó demasiado en responder. Probá volver a procesar el documento."
                        .to_string(),
                    "No se pudo conectar con el servicio de lectura. Probá volver a procesar el documento."
                        .to_string(),
                    "La respuesta del servicio de lectura no es válida.".to_string(),
                ],
                Target::OpenRouter => [
                    format!("{AI} no está configurado."),
                    format!("{AI} tardó demasiado en responder. Probá de nuevo."),
                    "No se pudo completar el pedido al servicio de inteligencia artificial. Probá de nuevo."
                        .to_string(),
                    format!("{AI} devolvió una respuesta que no es válida. Probá de nuevo."),
                ],
                Target::Meta => [
                    "La integración de WhatsApp no está configurada.".to_string(),
                    "WhatsApp tardó demasiado en responder. Probá de nuevo.".to_string(),
                    "No se pudo conectar con WhatsApp. Probá de nuevo.".to_string(),
                    "WhatsApp devolvió una respuesta que no es válida. Probá de nuevo.".to_string(),
                ],
            };
            for (err, status, code, detail) in [
                (
                    OutboundError::NotConfigured(target),
                    503,
                    "UPSTREAM_NOT_CONFIGURED",
                    &off,
                ),
                (
                    OutboundError::Timeout(target),
                    504,
                    "UPSTREAM_TIMEOUT",
                    &slow,
                ),
                (
                    OutboundError::Unreachable(target),
                    502,
                    "UPSTREAM_ERROR",
                    &down,
                ),
                (
                    OutboundError::Status {
                        target,
                        status: 500,
                    },
                    502,
                    "UPSTREAM_ERROR",
                    &down,
                ),
                (
                    OutboundError::ResponseTooLarge { target, limit: 5 },
                    502,
                    "UPSTREAM_ERROR",
                    &down,
                ),
                (
                    OutboundError::Malformed {
                        target,
                        reason: "body is not JSON",
                    },
                    502,
                    "UPSTREAM_MALFORMED",
                    &bad,
                ),
            ] {
                check(&err, ApiError::from(err.clone()), status, code, detail);
            }
        }
    }

    #[test]
    fn storage_errors_answer_spanish_with_their_status_and_stable_code() {
        const NO_ACCESS: &str = "No se pudo acceder al archivo.";
        for (err, status, code, detail) in [
            (
                StorageError::NotConfigured,
                503,
                "STORAGE_NOT_CONFIGURED",
                "El almacenamiento de archivos no está configurado.",
            ),
            (
                StorageError::TooLarge { limit: 5 },
                413,
                "STORAGE_OBJECT_TOO_LARGE",
                "El archivo supera el tamaño máximo permitido.",
            ),
            (
                StorageError::ContentTypeNotAllowed,
                415,
                "STORAGE_CONTENT_TYPE_NOT_ALLOWED",
                "Ese tipo de archivo no está permitido.",
            ),
            (
                StorageError::NotFound,
                404,
                "STORAGE_OBJECT_NOT_FOUND",
                "No se encontró el archivo.",
            ),
            (
                StorageError::InvalidKey,
                400,
                "STORAGE_INVALID_KEY",
                NO_ACCESS,
            ),
            (
                StorageError::InvalidExpiry,
                400,
                "STORAGE_INVALID_EXPIRY",
                NO_ACCESS,
            ),
            (
                StorageError::Upstream("provider unreachable"),
                502,
                "STORAGE_ERROR",
                "No se pudo acceder al almacenamiento de archivos. Probá de nuevo.",
            ),
        ] {
            check(&err, ApiError::from(err.clone()), status, code, detail);
        }
    }
}
