//! User onboarding (user-onboarding S1, S2, S4, S5): invitation by email, password links sent by
//! the admin or requested by the person, and the public redemption of a link.
//!
//! * `POST /api/v1/admin/users` and `POST /api/v1/admin/users/{id}/password-link` need
//!   `setup:manage`; the admin never sees a password or a token.
//! * `POST /api/v1/auth/password/forgot`, `GET /api/v1/auth/password/token/{token}` and
//!   `POST /api/v1/auth/password/reset` are public (the tenant comes from the Host).
//!
//! A link is 32 random bytes in base64url; only its SHA-256 is stored (`password_tokens`, forced
//! RLS), single use, 48 h for an invitation and 1 h for a recovery. Redeeming one sets the
//! argon2id hash, clears `must_change_password` and revokes every refresh token of the user.

use std::time::Instant;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, Duration, Utc};
use uuid::Uuid;
use vantegrate_core_auth::{hash_password, hash_refresh_token, new_link_token};
use vantegrate_core_mailer::{Mail, MailError, TenantLogo, templates};
use vantegrate_core_store::auth::NewUser;
use vantegrate_core_store::password_tokens::{
    ConsumeOutcome, NewPasswordToken, PasswordTokenView, TokenPurpose,
};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{StoreError, TenantContext, TenantTx};
use vantegrate_core_types::onboarding::{
    ForgotPasswordRequest, ForgotPasswordResponse, InvitationState, InvitationStatusResponse,
    InviteUserRequest, InviteUserResponse, PasswordLinkPurpose, PasswordLinkResponse,
    PasswordTokenInfo, ResetPasswordRequest,
};
use vantegrate_core_types::{FieldError, canonical_email};

use crate::app::AppState;
use crate::auth::{ClientIp, parse_json};
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::permission_sets::{existing_key, guard_permissions, iso, keep_platform_tools};
use crate::validation::{
    Fields, MAX_DISPLAY_NAME_CHARS, MAX_PASSWORD_LEN, MIN_NEW_PASSWORD_LEN, require_strong_password,
};

/// How long an invitation link works.
pub const INVITE_TTL_HOURS: u32 = 48;
/// How long a recovery link works.
pub const RESET_TTL_HOURS: u32 = 1;
/// Path of the web page that redeems a link (`?token=`); the same page serves both purposes.
pub const LINK_PATH: &str = "/restablecer-contrasena";
/// Most permission sets an invitation may assign.
const MAX_SET_KEYS: usize = 100;
/// A link token is 43 characters; anything much longer cannot be one.
const MAX_TOKEN_LEN: usize = 128;

pub fn admin_routes() -> Router<AppState> {
    Router::new()
        .route("/", post(invite_user))
        .route("/{id}/password-link", post(send_password_link))
        .route("/{id}/invitation", get(invitation_status))
}

pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/password/forgot", post(forgot))
        .route("/password/token/{token}", get(token_info))
        .route("/password/reset", post(reset))
}

fn internal(e: &StoreError) -> ApiError {
    ApiError::internal(e)
}

fn ttl(purpose: TokenPurpose) -> u32 {
    match purpose {
        TokenPurpose::Invite => INVITE_TTL_HOURS,
        TokenPurpose::Reset => RESET_TTL_HOURS,
    }
}

fn dto_purpose(purpose: TokenPurpose) -> PasswordLinkPurpose {
    match purpose {
        TokenPurpose::Invite => PasswordLinkPurpose::Invite,
        TokenPurpose::Reset => PasswordLinkPurpose::Reset,
    }
}

/// `https://<tenant>.<domain>/restablecer-contrasena?token=<token>`.
fn link_for(state: &AppState, tenant: &TenantContext, token: &str) -> String {
    link_url(&state.config.public_web_url_template, tenant.slug(), token)
}

/// The link of `token` on the web of tenant `slug`, from a `{slug}` URL template.
pub fn link_url(url_template: &str, slug: &str, token: &str) -> String {
    link_url_at(url_template, slug, LINK_PATH, token)
}

/// The link of `token` to the web page `path` of tenant `slug` (`path` starts with `/`).
pub(crate) fn link_url_at(url_template: &str, slug: &str, path: &str, token: &str) -> String {
    let base = url_template.replace("{slug}", slug);
    format!("{}{path}?token={token}", base.trim_end_matches('/'))
}

/// The invitation e-mail Setup sends and `provision` sends: the same template and validity.
pub fn invitation_mail(
    url_template: &str,
    slug: &str,
    tenant_name: &str,
    email: &str,
    display_name: &str,
    token: &str,
) -> Mail {
    Mail {
        to: email.to_string(),
        to_name: display_name.to_string(),
        content: templates::invitation(
            tenant_name,
            display_name,
            &link_url(url_template, slug, token),
            INVITE_TTL_HOURS,
        ),
    }
}

/// A hash nobody can log in with: the password behind it is random and thrown away. It only
/// makes the stored hash well formed for a user who sets the real one by redeeming a link.
pub fn unusable_password_hash() -> Result<String, vantegrate_core_auth::HashError> {
    hash_password(&new_link_token())
}

/// A fresh invitation token and the data to store for it: plaintext (for the e-mail only) and
/// the hash and expiry that go to `password_tokens`.
pub fn new_invite_token() -> (String, vantegrate_core_store::seed::InviteLink) {
    let token = new_link_token();
    let link = vantegrate_core_store::seed::InviteLink {
        token_hash: hash_refresh_token(&token),
        expires_at: Utc::now() + Duration::hours(i64::from(INVITE_TTL_HOURS)),
    };
    (token, link)
}

/// A fresh link for `user_id`, stored (hash only) in `tx` and replacing the earlier unused ones of
/// the same purpose. Returns the plaintext token (for the email only) and its expiry.
async fn issue_link(
    tx: &mut TenantTx,
    user_id: Uuid,
    purpose: TokenPurpose,
    created_by: Option<Uuid>,
) -> Result<(String, DateTime<Utc>), ApiError> {
    let token = new_link_token();
    let expires_at = Utc::now() + Duration::hours(i64::from(ttl(purpose)));
    tx.insert_password_token(&NewPasswordToken {
        user_id,
        purpose,
        token_hash: hash_refresh_token(&token),
        expires_at,
        created_by,
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok((token, expires_at))
}

/// Loads the configured company display name and optional brand logo for transactional emails.
pub(crate) async fn load_email_brand(
    tx: &mut TenantTx,
) -> Result<(String, Option<TenantLogo>), ApiError> {
    let profile = tx.company_profile().await.map_err(|e| internal(&e))?;
    let logo = tx
        .tenant_brand_logo()
        .await
        .map_err(|e| internal(&e))?
        .filter(|row| !row.bytes.is_empty() && !row.content_type.trim().is_empty())
        .map(|row| TenantLogo {
            content_type: row.content_type,
            bytes: row.bytes,
        });
    Ok((profile.display_name, logo))
}

/// Who gets an email and what it says.
struct Delivery<'a> {
    state: &'a AppState,
    tenant: &'a TenantContext,
    tenant_name: &'a str,
    tenant_logo: Option<&'a TenantLogo>,
    email: &'a str,
    display_name: &'a str,
    purpose: TokenPurpose,
    token: &'a str,
}

impl Delivery<'_> {
    async fn send(&self) -> Result<(), MailError> {
        let link = link_for(self.state, self.tenant, self.token);
        let hours = ttl(self.purpose);
        let content = match self.purpose {
            TokenPurpose::Invite => templates::invitation_with_logo(
                self.tenant_name,
                self.display_name,
                &link,
                hours,
                self.tenant_logo,
            ),
            TokenPurpose::Reset => templates::recovery_with_logo(
                self.tenant_name,
                self.display_name,
                &link,
                hours,
                self.tenant_logo,
            ),
        };
        self.state
            .mailer
            .send(&Mail {
                to: self.email.to_string(),
                to_name: self.display_name.to_string(),
                content,
            })
            .await
    }

    /// For admin actions: a failed send is a 503 that says the data was saved.
    async fn send_for_admin(&self, saved: &str) -> Result<(), ApiError> {
        self.send().await.map_err(|e| mail_not_sent(saved, &e))
    }
}

/// The 503 `EMAIL_NOT_SENT` an admin action answers when `saved` was stored but its mail failed.
pub(crate) fn mail_not_sent(saved: &str, e: &MailError) -> ApiError {
    let why = match e {
        MailError::NotConfigured => "el envío de correos no está configurado",
        MailError::InvalidAddress => "esa dirección no puede recibir correos",
        MailError::Transport => "el servidor de correo no aceptó el mensaje",
    };
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        code::EMAIL_NOT_SENT,
        format!("{saved}, pero no se pudo enviar el correo: {why}."),
    )
}

/// What [`create_invited_user`] needs.
pub(crate) struct Invite {
    pub email: String,
    pub display_name: String,
    /// Role node to create the user under, with its key for the "role deleted meanwhile" 409.
    pub role: Option<(Uuid, String)>,
    pub permission_set_keys: Vec<String>,
}

pub(crate) struct Invited {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    /// `None` when no invitation was issued.
    pub expires_at: Option<DateTime<Utc>>,
}

/// The one way to create a user without a password chosen by anybody: the user gets an
/// unrecoverable random hash and `must_change_password`, their permission sets, an invitation
/// link (48 h) and an audit row, all in one transaction; the email goes out after the commit.
/// [`create_user_deferring`] with `send_invitation == false` has no link and no email (audit action `user_create`
/// instead of `user_invite`): the invitation is sent later from `password-link`.
/// `409 CONFLICT` for an existing email (nothing is stored), `404 PERMISSION_SET_NOT_FOUND` for an
/// unknown set, `503 EMAIL_NOT_SENT` when the user was saved but the mail could not be sent (the
/// admin resends it from `password-link`).
pub(crate) async fn create_invited_user(
    state: &AppState,
    guard: &RequireCapability<SetupManage>,
    invite: Invite,
) -> Result<Invited, ApiError> {
    create_user_deferring(state, guard, invite, true).await
}

/// [`create_invited_user`] with the choice of not issuing the invitation yet.
pub(crate) async fn create_user_deferring(
    state: &AppState,
    guard: &RequireCapability<SetupManage>,
    invite: Invite,
    send_invitation: bool,
) -> Result<Invited, ApiError> {
    let tenant = &guard.principal.tenant;
    let actor = guard.principal.user.id;
    // An address the mailer cannot deliver to would leave a user nobody can invite.
    if !vantegrate_core_mailer::is_deliverable_address(&invite.email) {
        return Err(ApiError::validation(vec![FieldError {
            pointer: "/email".into(),
            detail: "email must be an address that can receive mail".into(),
        }]));
    }
    // Nobody ever learns this password: it only makes the stored hash well formed.
    let password_hash = tokio::task::spawn_blocking(unusable_password_hash)
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;

    let mut tx = state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))?;
    let mut set_ids = Vec::with_capacity(invite.permission_set_keys.len());
    for key in &invite.permission_set_keys {
        existing_key(key)?;
        let id = tx
            .find_permission_set_id(key)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(|| ApiError::permission_set_not_found(key))?;
        set_ids.push(id);
    }
    let created = tx
        .insert_user(&NewUser {
            email: invite.email,
            password_hash,
            display_name: invite.display_name,
            must_change_password: true,
        })
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::conflict(code::CONFLICT, "Ya existe una persona con ese email"))?;
    if let Some((role_id, role_key)) = &invite.role {
        tx.set_user_role(created.id, Some(*role_id))
            .await
            .map_err(|e| {
                if e.is_foreign_key_violation() {
                    ApiError::conflict(code::UNKNOWN_ROLE, format!("No existe el rol '{role_key}'"))
                } else {
                    internal(&e)
                }
            })?;
    }
    if !set_ids.is_empty() {
        let before = guard_permissions(&mut tx, actor).await?;
        for set_id in set_ids {
            tx.assign_permission_set(created.id, set_id, None)
                .await
                .map_err(|e| internal(&e))?;
        }
        keep_platform_tools(&mut tx, &before).await?;
    }
    let issued = if send_invitation {
        Some(issue_link(&mut tx, created.id, TokenPurpose::Invite, Some(actor)).await?)
    } else {
        None
    };
    let after = serde_json::json!({
        "email": created.email,
        "displayName": created.display_name,
        "permissionSetKeys": invite.permission_set_keys,
    });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: if issued.is_some() {
            "user_invite"
        } else {
            "user_create"
        },
        section: "users",
        target_type: "user",
        target_key: &created.id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    let brand = if issued.is_some() {
        Some(load_email_brand(&mut tx).await?)
    } else {
        None
    };
    tx.commit().await.map_err(|e| internal(&e))?;

    let (Some((token, expires_at)), Some((tenant_name, tenant_logo))) = (issued, brand) else {
        return Ok(Invited {
            id: created.id,
            email: created.email,
            display_name: created.display_name,
            expires_at: None,
        });
    };
    Delivery {
        state,
        tenant,
        tenant_name: &tenant_name,
        tenant_logo: tenant_logo.as_ref(),
        email: &created.email,
        display_name: &created.display_name,
        purpose: TokenPurpose::Invite,
        token: &token,
    }
    .send_for_admin("Se creó el usuario")
    .await?;
    Ok(Invited {
        id: created.id,
        email: created.email,
        display_name: created.display_name,
        expires_at: Some(expires_at),
    })
}

pub(crate) struct CreatedUser {
    pub email: String,
    pub display_name: String,
}

/// Creates a user inside an already-open tenant transaction (used by VantiOS confirmed actions),
/// enforcing canonical deliverable email, display name length, role and permission-set resolution,
/// unusable password hash (`must_change_password = true`), and `setup_audit_trail`.
pub(crate) async fn create_user_in_tx(
    tx: &mut TenantTx,
    actor: Uuid,
    email: &str,
    display_name: &str,
    role_key: Option<&str>,
    permission_set_keys: &[String],
    origin: Option<&serde_json::Value>,
) -> Result<CreatedUser, ApiError> {
    let mut fields = Fields::new();
    fields
        .required_text(display_name, "/name", "name")
        .max_chars(display_name, MAX_DISPLAY_NAME_CHARS, "/name", "name")
        .email(email, "/email")
        .check(
            permission_set_keys.len() <= MAX_SET_KEYS,
            "/permissionSetKeys",
            "permissionSetKeys has too many entries",
        );
    for (i, key) in permission_set_keys.iter().enumerate() {
        fields.required(
            key,
            &format!("/permissionSetKeys/{i}"),
            "permission set key",
        );
    }
    fields.finish()?;

    let clean_email = canonical_email(email).ok_or_else(|| {
        ApiError::validation(vec![FieldError {
            pointer: "/email".into(),
            detail: "email must be a valid email address".into(),
        }])
    })?;
    if !vantegrate_core_mailer::is_deliverable_address(&clean_email) {
        return Err(ApiError::validation(vec![FieldError {
            pointer: "/email".into(),
            detail: "email must be an address that can receive mail".into(),
        }]));
    }

    let role = match role_key.map(str::trim).filter(|s| !s.is_empty()) {
        Some(rk) => {
            let role_id = tx
                .find_role_id_by_key(rk)
                .await
                .map_err(|e| internal(&e))?
                .ok_or_else(|| {
                    ApiError::conflict(code::UNKNOWN_ROLE, format!("No existe el rol '{rk}'"))
                })?;
            Some((role_id, rk.to_string()))
        }
        None => None,
    };

    let mut keys = Vec::new();
    for key in permission_set_keys {
        if !keys.contains(key) {
            keys.push(key.clone());
        }
    }
    let mut set_ids = Vec::with_capacity(keys.len());
    for key in &keys {
        existing_key(key)?;
        let id = tx
            .find_permission_set_id(key)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(|| ApiError::permission_set_not_found(key))?;
        set_ids.push(id);
    }

    let password_hash = tokio::task::spawn_blocking(unusable_password_hash)
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;

    let created = tx
        .insert_user(&NewUser {
            email: clean_email,
            password_hash,
            display_name: display_name.trim().to_string(),
            must_change_password: true,
        })
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::conflict(code::CONFLICT, "Ya existe una persona con ese email"))?;

    if let Some((role_id, rk)) = role {
        tx.set_user_role(created.id, Some(role_id))
            .await
            .map_err(|e| {
                if e.is_foreign_key_violation() {
                    ApiError::conflict(code::UNKNOWN_ROLE, format!("No existe el rol '{rk}'"))
                } else {
                    internal(&e)
                }
            })?;
    }
    if !set_ids.is_empty() {
        let before = guard_permissions(tx, actor).await?;
        for set_id in set_ids {
            tx.assign_permission_set(created.id, set_id, None)
                .await
                .map_err(|e| internal(&e))?;
        }
        keep_platform_tools(tx, &before).await?;
    }

    let mut after = serde_json::json!({
        "email": created.email,
        "displayName": created.display_name,
        "permissionSetKeys": keys,
    });
    if let (Some(serde_json::Value::Object(extra)), Some(members)) = (origin, after.as_object_mut())
    {
        members.extend(extra.clone());
    }
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: "user_create",
        section: "users",
        target_type: "user",
        target_key: &created.id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;

    Ok(CreatedUser {
        email: created.email,
        display_name: created.display_name,
    })
}

/// `POST /api/v1/admin/users` (201): creates the user and emails the invitation.
async fn invite_user(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: InviteUserRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .required_text(&req.name, "/name", "name")
        .max_chars(&req.name, MAX_DISPLAY_NAME_CHARS, "/name", "name")
        .email(&req.email, "/email")
        .check(
            req.permission_set_keys.len() <= MAX_SET_KEYS,
            "/permissionSetKeys",
            "permissionSetKeys has too many entries",
        );
    for (i, key) in req.permission_set_keys.iter().enumerate() {
        fields.required(
            key,
            &format!("/permissionSetKeys/{i}"),
            "permission set key",
        );
    }
    fields.finish()?;
    let mut keys = Vec::new();
    for key in req.permission_set_keys {
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    let invited = create_user_deferring(
        &state,
        &guard,
        Invite {
            email: req.email,
            display_name: req.name,
            role: None,
            permission_set_keys: keys.clone(),
        },
        req.send_invitation.unwrap_or(true),
    )
    .await?;
    let body = InviteUserResponse {
        id: invited.id.to_string(),
        email: invited.email,
        display_name: invited.display_name,
        permission_set_keys: keys,
        expires_at: invited.expires_at.map(iso),
        invitation_sent: invited.expires_at.is_some(),
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// `GET /api/v1/admin/users/{id}/invitation` (200): `pending` (created without sending the
/// invitation), `sent` or `accepted` (the person already has a password).
async fn invitation_status(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<InvitationStatusResponse>, ApiError> {
    let user_id = Uuid::parse_str(&id).map_err(|_| ApiError::user_not_found())?;
    let mut tx = state
        .store
        .begin_tenant(&guard.principal.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = tx
        .find_user_by_id(user_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::user_not_found)?;
    let state = if !user.must_change_password {
        InvitationState::Accepted
    } else if tx.has_invitation(user.id).await.map_err(|e| internal(&e))? {
        InvitationState::Sent
    } else {
        InvitationState::Pending
    };
    Ok(Json(InvitationStatusResponse { state }))
}

/// `POST /api/v1/admin/users/{id}/password-link` (202): emails a fresh link to the user. For a
/// user who never set a password it is the invitation (48 h), also when none was ever issued;
/// otherwise a recovery link (1 h). `503 EMAIL_NOT_SENT` when the mail could not be sent.
async fn send_password_link(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let tenant = &guard.principal.tenant;
    let actor = guard.principal.user.id;
    let user_id = Uuid::parse_str(&id).map_err(|_| ApiError::user_not_found())?;
    let mut tx = state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = tx
        .find_user_by_id(user_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::user_not_found)?;
    if !user.is_active {
        return Err(ApiError::conflict(
            code::USER_INACTIVE,
            "La persona no está activa",
        ));
    }
    // Someone who never chose a password gets the invitation, also when none was ever issued
    // (a user created with `sendInvitation: false`).
    let purpose = if user.must_change_password {
        TokenPurpose::Invite
    } else {
        TokenPurpose::Reset
    };
    let (token, expires_at) = issue_link(&mut tx, user.id, purpose, Some(actor)).await?;
    let after = serde_json::json!({ "purpose": purpose.as_str() });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: "password_link_send",
        section: "users",
        target_type: "user",
        target_key: &user.id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    let (tenant_name, tenant_logo) = load_email_brand(&mut tx).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Delivery {
        state: &state,
        tenant,
        tenant_name: &tenant_name,
        tenant_logo: tenant_logo.as_ref(),
        email: &user.email,
        display_name: &user.display_name,
        purpose,
        token: &token,
    }
    .send_for_admin("Se creó el enlace")
    .await?;
    Ok((
        StatusCode::ACCEPTED,
        Json(PasswordLinkResponse {
            purpose: dto_purpose(purpose),
            expires_at: iso(expires_at),
        }),
    )
        .into_response())
}

/// `POST /api/v1/auth/password/forgot` (202, always the same body). The request is budgeted per
/// IP and per email+tenant whether or not the email exists. The lookup, the link and the send run
/// after the response, so neither the body nor the timing tells an existing email from an unknown
/// one; a mailer that is not configured is only logged.
async fn forgot(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: ForgotPasswordRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields.email(&req.email, "/email");
    fields.finish()?;
    let email = canonical_email(&req.email).ok_or_else(|| internal(&StoreError::InvalidEmail))?;
    state
        .forgot_limiter
        .check(ip, &tenant.id().to_string(), &email, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;

    tokio::spawn(async move {
        if let Err(e) = send_recovery(&state, &tenant, &email).await {
            // No email, no user id: only that a recovery request failed, and why in general.
            tracing::warn!(error = %e.detail, "password recovery request could not be completed");
        }
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(ForgotPasswordResponse { ok: true }),
    )
        .into_response())
}

async fn send_recovery(
    state: &AppState,
    tenant: &TenantContext,
    email: &str,
) -> Result<(), ApiError> {
    if !state.mailer.is_configured() {
        return Err(ApiError::internal(&MailError::NotConfigured));
    }
    let mut tx = state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))?;
    let Some(user) = tx
        .find_user_by_email(email)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
    else {
        return Ok(());
    };
    let (token, _) = issue_link(&mut tx, user.id, TokenPurpose::Reset, None).await?;
    let (tenant_name, tenant_logo) = load_email_brand(&mut tx).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Delivery {
        state,
        tenant,
        tenant_name: &tenant_name,
        tenant_logo: tenant_logo.as_ref(),
        email: &user.email,
        display_name: &user.display_name,
        purpose: TokenPurpose::Reset,
        token: &token,
    }
    .send()
    .await
    .map_err(|e| ApiError::internal(&e))
}

pub(crate) fn gone(codename: &'static str, detail: &str) -> ApiError {
    ApiError::new(StatusCode::GONE, codename, detail)
}

/// The 410 for a link that cannot be used. One answer for unknown, used, replaced, foreign-tenant
/// and inactive-user links; a distinct one only for a plain expiry.
fn unusable(view: Option<&PasswordTokenView>) -> Option<ApiError> {
    match view {
        None => Some(gone(code::LINK_INVALID, "This link is not valid")),
        Some(v) if v.used || !v.user_is_active => {
            Some(gone(code::LINK_INVALID, "This link is not valid"))
        }
        Some(v) if v.expired => Some(gone(code::LINK_EXPIRED, "This link has expired")),
        Some(_) => None,
    }
}

pub(crate) fn token_hash_of(token: &str) -> Result<String, ApiError> {
    if token.is_empty() || token.len() > MAX_TOKEN_LEN {
        return Err(gone(code::LINK_INVALID, "This link is not valid"));
    }
    Ok(hash_refresh_token(token))
}

/// `a***@example.test`.
fn mask_email(email: &str) -> String {
    match email.split_once('@') {
        Some((local, domain)) => {
            let first: String = local.chars().take(1).collect();
            format!("{first}***@{domain}")
        }
        None => "***".into(),
    }
}

/// `GET /api/v1/auth/password/token/{token}`: what the holder of a link needs to recognise it.
async fn token_info(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    Path(token): Path<String>,
) -> Result<Json<PasswordTokenInfo>, ApiError> {
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let hash = token_hash_of(&token)?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let view = tx
        .find_password_token(&hash)
        .await
        .map_err(|e| internal(&e))?;
    drop(tx);
    if let Some(err) = unusable(view.as_ref()) {
        return Err(err);
    }
    let v = view.ok_or_else(|| gone(code::LINK_INVALID, "This link is not valid"))?;
    Ok(Json(PasswordTokenInfo {
        purpose: dto_purpose(v.purpose),
        display_name: v.display_name,
        email_masked: mask_email(&v.email),
        expires_at: iso(v.expires_at),
    }))
}

/// `POST /api/v1/auth/password/reset` (204): spends the link and sets the password. The policy of
/// `POST /auth/password` applies to the new password (at least 8 characters, not the email,
/// strength «Media» or better: 400 `PASSWORD_TOO_WEAK` before the link is spent).
/// Order: per-IP budget (429) -> body (400) -> link (410) -> hash -> one transaction that spends
/// the link (a concurrent second use gets 410), stores the hash, clears `must_change_password`,
/// revokes every refresh token of the user, ends their other unused links and writes the audit.
async fn reset(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    body: Bytes,
) -> Result<Response, ApiError> {
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let req: ResetPasswordRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .required(&req.token, "/token", "token")
        .required(&req.new_password, "/newPassword", "newPassword")
        .min_chars(
            &req.new_password,
            MIN_NEW_PASSWORD_LEN,
            "/newPassword",
            "newPassword",
        )
        .max_bytes(
            &req.new_password,
            MAX_PASSWORD_LEN,
            "/newPassword",
            "newPassword",
        );
    fields.finish()?;
    let hash = token_hash_of(&req.token)?;

    // Look first (read-only) so a dead link is a 410 and the email is known for the policy.
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let view = tx
        .find_password_token(&hash)
        .await
        .map_err(|e| internal(&e))?;
    drop(tx);
    if let Some(err) = unusable(view.as_ref()) {
        return Err(err);
    }
    let view = view.ok_or_else(|| gone(code::LINK_INVALID, "This link is not valid"))?;
    if req.new_password.trim().to_lowercase() == view.email {
        return Err(ApiError::validation(vec![FieldError {
            pointer: "/newPassword".into(),
            detail: "newPassword must not be the email address".into(),
        }]));
    }
    require_strong_password(&req.new_password, &view.email, tenant.slug())?;

    let new_password = req.new_password;
    let new_hash = tokio::task::spawn_blocking(move || hash_password(&new_password))
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let (user_id, purpose) = match tx
        .consume_password_token(&hash)
        .await
        .map_err(|e| internal(&e))?
    {
        ConsumeOutcome::Consumed { user_id, purpose } => (user_id, purpose),
        ConsumeOutcome::Expired => return Err(gone(code::LINK_EXPIRED, "This link has expired")),
        ConsumeOutcome::Invalid => return Err(gone(code::LINK_INVALID, "This link is not valid")),
    };
    let revoked = tx
        .replace_password(user_id, &new_hash, None)
        .await
        .map_err(|e| internal(&e))?;
    tx.expire_password_tokens_of_user(user_id)
        .await
        .map_err(|e| internal(&e))?;
    let after = serde_json::json!({ "purpose": purpose.as_str(), "revokedSessions": revoked });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: user_id,
        action: "password_reset",
        section: "account",
        target_type: "user",
        target_key: &user_id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    // Whoever locked themselves out guessing is not locked out of the password they just chose.
    state
        .limiter
        .record_success(&tenant.id().to_string(), &view.email);
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_masked_to_their_first_letter_and_domain() {
        assert_eq!(mask_email("ana.perez@example.test"), "a***@example.test");
        assert_eq!(mask_email("x@y.test"), "x***@y.test");
        assert_eq!(mask_email("broken"), "***");
    }

    #[test]
    fn oversized_or_empty_tokens_are_invalid_links_without_hashing() {
        assert_eq!(token_hash_of("").unwrap_err().status, StatusCode::GONE);
        assert_eq!(
            token_hash_of(&"a".repeat(MAX_TOKEN_LEN + 1))
                .unwrap_err()
                .code,
            code::LINK_INVALID
        );
        assert_eq!(token_hash_of("abc").unwrap().len(), 64);
    }

    #[test]
    fn invitations_live_48_hours_and_recoveries_one() {
        assert_eq!(
            (ttl(TokenPurpose::Invite), ttl(TokenPurpose::Reset)),
            (48, 1)
        );
    }

    #[test]
    fn unusable_links_answer_one_invalid_code_and_a_distinct_expired_one() {
        let view = |used, expired, active| PasswordTokenView {
            purpose: TokenPurpose::Reset,
            expires_at: Utc::now(),
            used,
            expired,
            user_id: Uuid::nil(),
            email: "a@x.test".into(),
            display_name: "A".into(),
            user_is_active: active,
        };
        assert_eq!(unusable(None).unwrap().code, code::LINK_INVALID);
        assert_eq!(
            unusable(Some(&view(true, false, true))).unwrap().code,
            code::LINK_INVALID
        );
        assert_eq!(
            unusable(Some(&view(false, false, false))).unwrap().code,
            code::LINK_INVALID
        );
        assert_eq!(
            unusable(Some(&view(false, true, true))).unwrap().code,
            code::LINK_EXPIRED
        );
        assert!(unusable(Some(&view(false, false, true))).is_none());
    }
}
