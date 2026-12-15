//! User administration DTOs (`/api/v1/admin/users/{id}/deactivate|reactivate|sessions/revoke`,
//! user-admin S4, S5).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// Response of `deactivate` and `reactivate`: the state of the person after the call.
/// `changed` is `false` when they were already in that state (the call is idempotent: nothing
/// was written, no audit row).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserActiveResponse {
    pub id: String,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    pub changed: bool,
}

/// Response of `sessions/revoke`: how many live refresh tokens were revoked. The access tokens
/// already issued stop working at once whatever this number is.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevokeSessionsResponse {
    #[typeshare(serialized_as = "u32")]
    pub revoked: u64,
}

/// Body of `POST /api/v1/admin/users/{id}/email`: the address the person should have.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangeEmailRequest {
    pub email: String,
}

/// Response (202) of `POST /api/v1/admin/users/{id}/email`: the change is pending until the
/// owner of `newEmail` opens the link mailed there; the person keeps logging in with the current
/// email meanwhile.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangeEmailResponse {
    #[serde(rename = "newEmail")]
    pub new_email: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
}

/// What the holder of an email-change link sees (`GET /api/v1/auth/email-change/token/{token}`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmailChangeTokenInfo {
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "newEmail")]
    pub new_email: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
}

/// Body of `POST /api/v1/auth/email-change/confirm`.
#[typeshare]
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfirmEmailChangeRequest {
    pub token: String,
}

// The token is a credential: never printed by `{:?}`.
impl std::fmt::Debug for ConfirmEmailChangeRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ConfirmEmailChangeRequest { token: <redacted> }")
    }
}

/// Response (200) of `POST /api/v1/admin/users/{id}/login-as` and of
/// `POST /api/v1/auth/login-as/refresh` (login-as S2, S5): an access token whose subject is the
/// person being viewed and that also names the administrator (`act`) and the view (`las`). There
/// is NO refresh token: the view is renewed only through `login-as/refresh` while it is open.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginAsResponse {
    #[serde(rename = "accessToken")]
    pub access_token: String,
    #[serde(rename = "expiresIn")]
    #[typeshare(serialized_as = "u32")]
    pub expires_in: u64,
    /// Id of the "Ver como" session.
    #[serde(rename = "sessionId")]
    pub session_id: String,
}

/// Response (200) of `POST /api/v1/auth/login-as/exit`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginAsExitResponse {
    pub ok: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn responses_use_the_documented_member_names() {
        assert_eq!(
            serde_json::to_value(UserActiveResponse {
                id: "i".into(),
                is_active: false,
                changed: true
            })
            .unwrap(),
            json!({"id":"i","isActive":false,"changed":true})
        );
        assert_eq!(
            serde_json::to_value(RevokeSessionsResponse { revoked: 2 }).unwrap(),
            json!({"revoked": 2})
        );
        assert_eq!(
            serde_json::to_value(LoginAsResponse {
                access_token: "t".into(),
                expires_in: 900,
                session_id: "s".into()
            })
            .unwrap(),
            json!({"accessToken":"t","expiresIn":900,"sessionId":"s"})
        );
        assert_eq!(
            serde_json::to_value(LoginAsExitResponse { ok: true }).unwrap(),
            json!({"ok": true})
        );
        assert_eq!(
            serde_json::to_value(ChangeEmailResponse {
                new_email: "n@x.test".into(),
                expires_at: "t".into()
            })
            .unwrap(),
            json!({"newEmail":"n@x.test","expiresAt":"t"})
        );
        assert_eq!(
            serde_json::to_value(EmailChangeTokenInfo {
                display_name: "A".into(),
                new_email: "n@x.test".into(),
                expires_at: "t".into()
            })
            .unwrap(),
            json!({"displayName":"A","newEmail":"n@x.test","expiresAt":"t"})
        );
        assert!(
            !format!(
                "{:?}",
                ConfirmEmailChangeRequest {
                    token: "secret".into()
                }
            )
            .contains("secret")
        );
    }
}
