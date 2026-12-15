//! Invitation and password-link DTOs (user-onboarding S1, S2, S4). The link token only travels in
//! the email and in the body of `POST /auth/password/reset`; no response ever carries it.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// `POST /api/v1/admin/users`: creates the user without a usable password and emails them an
/// invitation link (valid 48 hours).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct InviteUserRequest {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default, rename = "permissionSetKeys")]
    pub permission_set_keys: Vec<String>,
    /// `false` creates the user without a link and without sending any email, so the admin can
    /// try the account first and send the invitation later (`password-link`). Default `true`.
    #[serde(
        default,
        rename = "sendInvitation",
        skip_serializing_if = "Option::is_none"
    )]
    pub send_invitation: Option<bool>,
}

fn yes() -> bool {
    true
}

fn is_true(v: &bool) -> bool {
    *v
}

/// `POST /api/v1/admin/users` response (`201`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InviteUserResponse {
    pub id: String,
    pub email: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "permissionSetKeys")]
    pub permission_set_keys: Vec<String>,
    /// When the invitation link stops working (RFC 3339); absent when no invitation was sent.
    #[serde(default, rename = "expiresAt", skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    /// `false` when the user was created without sending the invitation; omitted when it went out.
    #[serde(
        default = "yes",
        rename = "invitationSent",
        skip_serializing_if = "is_true"
    )]
    pub invitation_sent: bool,
}

/// Where the invitation of a user stands: `pending` (created without sending it), `sent` (a link
/// went out and the person has not set a password yet) or `accepted` (they have a password).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InvitationState {
    Pending,
    Sent,
    Accepted,
}

/// `GET /api/v1/admin/users/{id}/invitation` response (`200`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InvitationStatusResponse {
    pub state: InvitationState,
}

/// What a link is for: `invite` creates the first password, `reset` replaces a forgotten one.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PasswordLinkPurpose {
    Invite,
    Reset,
}

/// `POST /api/v1/admin/users/{id}/password-link` response (`202`): which link was emailed. The
/// admin never sees the link, the token or a password.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PasswordLinkResponse {
    pub purpose: PasswordLinkPurpose,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
}

/// `POST /api/v1/auth/password/forgot` request.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ForgotPasswordRequest {
    #[serde(default)]
    pub email: String,
}

/// `POST /api/v1/auth/password/forgot` response (`202`): identical whether or not the email
/// belongs to a user.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgotPasswordResponse {
    pub ok: bool,
}

/// `GET /api/v1/auth/password/token/{token}` response: only what the holder of the link needs to
/// recognise it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PasswordTokenInfo {
    pub purpose: PasswordLinkPurpose,
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// `a***@example.test`.
    #[serde(rename = "emailMasked")]
    pub email_masked: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
}

/// `POST /api/v1/auth/password/reset` request: spends the link and sets the password (`204`).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ResetPasswordRequest {
    #[serde(default)]
    pub token: String,
    #[serde(default, rename = "newPassword")]
    pub new_password: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dtos_use_camel_case_members_and_lowercase_purposes() {
        let r: InviteUserRequest = serde_json::from_value(
            json!({"name":"Ana","email":"a@x.test","permissionSetKeys":["ventas"]}),
        )
        .unwrap();
        assert_eq!(r.permission_set_keys, ["ventas"]);
        let missing: InviteUserRequest = serde_json::from_value(json!({})).unwrap();
        assert!(missing.name.is_empty() && missing.permission_set_keys.is_empty());
        assert!(
            missing.send_invitation.unwrap_or(true),
            "the invitation goes out by default"
        );
        let deferred: InviteUserRequest =
            serde_json::from_value(json!({"sendInvitation":false})).unwrap();
        assert_eq!(deferred.send_invitation, Some(false));
        assert_eq!(
            serde_json::to_value(PasswordLinkResponse {
                purpose: PasswordLinkPurpose::Invite,
                expires_at: "t".into()
            })
            .unwrap(),
            json!({"purpose":"invite","expiresAt":"t"})
        );
        assert_eq!(
            serde_json::to_value(PasswordTokenInfo {
                purpose: PasswordLinkPurpose::Reset,
                display_name: "Ana".into(),
                email_masked: "a***@x.test".into(),
                expires_at: "t".into()
            })
            .unwrap(),
            json!({"purpose":"reset","displayName":"Ana","emailMasked":"a***@x.test","expiresAt":"t"})
        );
        let reset: ResetPasswordRequest =
            serde_json::from_value(json!({"token":"t","newPassword":"p"})).unwrap();
        assert_eq!(
            (reset.token.as_str(), reset.new_password.as_str()),
            ("t", "p")
        );
    }
}
