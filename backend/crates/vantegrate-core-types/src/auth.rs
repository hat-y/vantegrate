//! Auth DTOs (`/api/v1/auth/*`). Field names follow the TS baseline (ADR-0001: unchanged),
//! except the login identifier, which is `email` (D5, S12).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// `POST /api/v1/auth/login`. Missing members deserialize to empty strings so the handler can
/// report them as validation errors, like the TS Zod schema (`min(1)`).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LoginRequest {
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub password: String,
}

/// `POST /api/v1/auth/login` response. `token` is the legacy alias of `accessToken`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginResponse {
    pub token: String,
    #[serde(rename = "accessToken")]
    pub access_token: String,
    #[serde(rename = "refreshToken")]
    pub refresh_token: String,
    /// Access token lifetime in seconds.
    #[serde(rename = "expiresIn")]
    #[typeshare(serialized_as = "u32")]
    pub expires_in: u64,
}

/// `POST /api/v1/auth/logout` request.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LogoutRequest {
    #[serde(default, rename = "refreshToken")]
    pub refresh_token: String,
}

/// `POST /api/v1/auth/logout` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogoutResponse {
    pub ok: bool,
}

/// `POST /api/v1/auth/refresh` request body, used only when the refresh cookie is absent.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RefreshRequest {
    #[serde(default, rename = "refreshToken")]
    pub refresh_token: String,
}

/// `POST /api/v1/auth/refresh` response: the rotated pair (no legacy `token` alias, like TS).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefreshResponse {
    #[serde(rename = "accessToken")]
    pub access_token: String,
    #[serde(rename = "refreshToken")]
    pub refresh_token: String,
    #[serde(rename = "expiresIn")]
    #[typeshare(serialized_as = "u32")]
    pub expires_in: u64,
}

/// `POST /api/v1/auth/logout-all` response: how many live refresh tokens were revoked.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogoutAllResponse {
    #[typeshare(serialized_as = "u32")]
    pub revoked: u64,
}

/// `POST /api/v1/auth/register` request: creates the user through the invitation path (S5): no
/// password is set or accepted, the person gets an email with a link to create their own.
/// `roleKey` is optional (a position in the visibility tree, ADR-0001 D16).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RegisterRequest {
    #[serde(default)]
    pub email: String,
    /// Only here to refuse it: a password chosen by somebody else is never stored (S5).
    #[serde(default)]
    #[typeshare(skip)]
    pub password: Option<String>,
    #[serde(default, rename = "displayName")]
    pub display_name: String,
    #[serde(default, rename = "roleKey")]
    pub role_key: Option<String>,
}

/// `POST /api/v1/auth/register` response (`201`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegisterResponse {
    pub id: String,
    pub email: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// `null` until RBAC lands (T9).
    #[serde(rename = "roleKey")]
    pub role_key: Option<String>,
}

/// `GET /api/v1/auth/me` response (S17).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeResponse {
    pub user: MeUser,
    /// Keys of the modules the tenant is licensed for, sorted (T35, ADR-0001 D41): the frontend
    /// hides the UI of the others.
    pub modules: Vec<String>,
    /// Slug of the app the user lands on when there is no last-used app (ui-espanol-inicio S10):
    /// among the permission set groups the user holds now (expired assignments excluded) that
    /// have a default app, the FIRST by group label (case-insensitive alphabetical, then group
    /// key) whose app the user can see (active, licensed module, `app.<slug>` visible and not
    /// hidden, same rules as `GET /api/v1/navigation`). `null` when there is none.
    #[serde(rename = "defaultAppSlug")]
    pub default_app_slug: Option<String>,
    /// Present only while an administrator is viewing as this person ("Ver como", login-as S5):
    /// the banner reads it. Absent in every ordinary session.
    #[serde(default, rename = "actingAs", skip_serializing_if = "Option::is_none")]
    pub acting_as: Option<ActingAs>,
}

/// Who is acting as `user` in a "Ver como" session (login-as S2, S5).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActingAs {
    /// Display name of the administrator who is viewing.
    #[serde(rename = "adminDisplayName")]
    pub admin_display_name: String,
    /// Display name of the person being viewed (the session's user).
    #[serde(rename = "userDisplayName")]
    pub user_display_name: String,
}

/// TS `{username, role_key, displayName, permissions[]}` with `email` instead of `username`.
/// `role_key` is `null` and `permissions` empty until RBAC lands (T9).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeUser {
    pub email: String,
    pub role_key: Option<String>,
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// Main permission set shown under the name (user-profile S1, L6): the set that grants
    /// `setup:manage` if the user has one (directly or through a group), else the first assigned
    /// by label; `null` without sets. The hierarchy role is never used.
    #[serde(rename = "permissionSetLabel")]
    pub permission_set_label: Option<String>,
    pub permissions: Vec<String>,
    /// A temporary password is still in place (S29): every route except `/me`, `/logout`,
    /// `/refresh` and `POST /auth/password` answers 403 `PASSWORD_CHANGE_REQUIRED`.
    #[serde(rename = "mustChangePassword")]
    pub must_change_password: bool,
    /// Address of the person's photo (`GET`, signed in), `null` without one.
    #[serde(rename = "photoUrl")]
    pub photo_url: Option<String>,
    /// What the person does in the company; `null` when not told, and inside «Ver como».
    #[serde(rename = "jobTitle")]
    pub job_title: Option<String>,
    /// As it was written; `null` when not told, and inside «Ver como».
    pub phone: Option<String>,
}

/// `PATCH /api/v1/me/details` and `PATCH /api/v1/admin/users/{id}/details` request: name (1..=120
/// characters), job title (up to 80) and phone (up to 40, 6 to 20 digits). A key that is not sent
/// does not change, so two people writing different details do not undo each other; `null` or blank
/// empties the last two.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersonDetailsPatch {
    pub display_name: Option<String>,
    #[serde(deserialize_with = "crate::groups::present")]
    pub job_title: Option<Option<String>>,
    #[serde(deserialize_with = "crate::groups::present")]
    pub phone: Option<Option<String>>,
}

/// The details of a person as they are stored: response of both `details` routes.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonDetails {
    pub display_name: String,
    pub job_title: Option<String>,
    pub phone: Option<String>,
}

/// `PUT /api/v1/me/display-name` and `PUT /api/v1/admin/users/{id}/display-name` request (user-profile
/// S2): trimmed, 1..=120 characters, no control characters.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct DisplayNameRequest {
    #[serde(default, rename = "displayName")]
    pub display_name: String,
}

/// Response of both display-name routes: the name as stored (trimmed).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DisplayNameResponse {
    #[serde(rename = "displayName")]
    pub display_name: String,
}

/// `POST /api/v1/auth/password` request: the logged-in user replaces their own password.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ChangePasswordRequest {
    #[serde(default, rename = "currentPassword")]
    pub current_password: String,
    #[serde(default, rename = "newPassword")]
    pub new_password: String,
}

/// `POST /api/v1/auth/password` response: `revoked` counts the OTHER refresh tokens (sessions)
/// that were revoked; the session that made the change keeps working.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangePasswordResponse {
    pub ok: bool,
    #[typeshare(serialized_as = "u32")]
    pub revoked: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn responses_use_the_ts_member_names() {
        let login = LoginResponse {
            token: "a".into(),
            access_token: "a".into(),
            refresh_token: "r".into(),
            expires_in: 900,
        };
        assert_eq!(
            serde_json::to_value(login).unwrap(),
            json!({"token":"a","accessToken":"a","refreshToken":"r","expiresIn":900})
        );
        let me = MeResponse {
            user: MeUser {
                email: "a@x.test".into(),
                role_key: None,
                display_name: "A".into(),
                permission_set_label: Some("Operador".into()),
                permissions: vec![],
                must_change_password: false,
                photo_url: None,
                job_title: None,
                phone: None,
            },
            modules: vec!["arconte".into()],
            default_app_slug: Some("sellium".into()),
            acting_as: None,
        };
        // `actingAs` exists only in a "Ver como" session; every ordinary `/me` is unchanged.
        let viewing = MeResponse {
            acting_as: Some(ActingAs {
                admin_display_name: "Ada".into(),
                user_display_name: "Ana".into(),
            }),
            ..me.clone()
        };
        assert_eq!(
            serde_json::to_value(viewing).unwrap()["actingAs"],
            json!({"adminDisplayName":"Ada","userDisplayName":"Ana"})
        );
        assert_eq!(
            serde_json::to_value(me).unwrap(),
            json!({"user":{"email":"a@x.test","role_key":null,"displayName":"A","permissionSetLabel":"Operador","permissions":[],"mustChangePassword":false,"photoUrl":null,"jobTitle":null,"phone":null},"modules":["arconte"],"defaultAppSlug":"sellium"})
        );
        assert_eq!(
            serde_json::to_value(LogoutResponse { ok: true }).unwrap(),
            json!({"ok": true})
        );
    }

    #[test]
    fn t8b_dtos_use_the_ts_member_names() {
        assert_eq!(
            serde_json::to_value(RefreshResponse {
                access_token: "a".into(),
                refresh_token: "r".into(),
                expires_in: 900,
            })
            .unwrap(),
            json!({"accessToken":"a","refreshToken":"r","expiresIn":900})
        );
        assert_eq!(
            serde_json::to_value(LogoutAllResponse { revoked: 3 }).unwrap(),
            json!({"revoked": 3})
        );
        assert_eq!(
            serde_json::to_value(RegisterResponse {
                id: "i".into(),
                email: "a@x.test".into(),
                display_name: "A".into(),
                role_key: None,
            })
            .unwrap(),
            json!({"id":"i","email":"a@x.test","displayName":"A","roleKey":null})
        );
        let r: RegisterRequest =
            serde_json::from_value(json!({"email":"a@x.test","displayName":"A","roleKey":"admin"}))
                .unwrap();
        assert_eq!(
            (
                r.password.as_deref(),
                r.display_name.as_str(),
                r.role_key.as_deref()
            ),
            (None, "A", Some("admin"))
        );
        let f: RefreshRequest = serde_json::from_value(json!({})).unwrap();
        assert_eq!(f.refresh_token, "");
    }

    #[test]
    fn requests_tolerate_missing_members() {
        let l: LoginRequest = serde_json::from_value(json!({"email": "a"})).unwrap();
        assert_eq!((l.email.as_str(), l.password.as_str()), ("a", ""));
        let o: LogoutRequest = serde_json::from_value(json!({"refreshToken": "t"})).unwrap();
        assert_eq!(o.refresh_token, "t");
    }
}
