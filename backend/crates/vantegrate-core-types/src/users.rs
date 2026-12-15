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
    }
}
