//! The turn pass: what Vantegrate sends the assistant's flow with each turn, so the flow can act
//! for one company and one conversation for a few minutes. No I/O: the caller passes the secret
//! and the clock.
//!
//! Format: `vtp1.<claims>.<HMAC-SHA256>`, both base64url. The HMAC key is derived from the
//! server's secret for this purpose only, so a session token never verifies as a pass, and the
//! format is not a JWT, so a pass never verifies as a session.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

/// Every pass starts with this, which tells it apart from the other bearer credentials.
pub const PREFIX: &str = "vtp1.";
/// How long a pass lasts.
pub const TTL_SECS: u64 = 600;
const PURPOSE: &[u8] = b"vantegrate.agent-turn-pass.v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnPass {
    #[serde(rename = "t")]
    pub tenant_id: Uuid,
    #[serde(rename = "c")]
    pub conversation_id: Uuid,
    /// This turn: what the gateway spends is stored under it.
    #[serde(rename = "j")]
    pub turn_id: Uuid,
    /// Unix seconds; the pass is dead from this instant on.
    #[serde(rename = "e")]
    pub expires_at: u64,
    /// Set on the pass of a test of the real flow: who runs it. Such a pass has no conversation
    /// and writes nothing.
    #[serde(rename = "u", default, skip_serializing_if = "Option::is_none")]
    pub tester: Option<Uuid>,
}

fn mac(secret: &str, head: &str) -> Hmac<Sha256> {
    let keyed = |key: &[u8], data: &[u8]| {
        let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
        mac.update(data);
        mac
    };
    let key = keyed(secret.as_bytes(), PURPOSE).finalize().into_bytes();
    keyed(&key, head.as_bytes())
}

pub fn sign(pass: &TurnPass, secret: &str) -> String {
    let claims = serde_json::to_vec(pass).expect("claims are serializable");
    let head = format!("{PREFIX}{}", B64.encode(claims));
    let tag = mac(secret, &head).finalize().into_bytes();
    format!("{head}.{}", B64.encode(tag))
}

/// `None` for anything that is not a live pass signed with `secret`.
pub fn verify(token: &str, secret: &str, now: u64) -> Option<TurnPass> {
    let (head, tag) = token.rsplit_once('.')?;
    let claims = head.strip_prefix(PREFIX)?;
    mac(secret, head)
        .verify_slice(&B64.decode(tag).ok()?)
        .ok()?;
    let pass: TurnPass = serde_json::from_slice(&B64.decode(claims).ok()?).ok()?;
    (now < pass.expires_at).then_some(pass)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jwt;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn pass() -> TurnPass {
        TurnPass {
            tenant_id: Uuid::from_u128(1),
            conversation_id: Uuid::from_u128(2),
            turn_id: Uuid::from_u128(3),
            expires_at: 2000,
            tester: None,
        }
    }

    #[test]
    fn a_pass_round_trips_until_it_expires() {
        let token = sign(&pass(), SECRET);
        assert!(token.starts_with(PREFIX));
        assert_eq!(verify(&token, SECRET, 1999), Some(pass()));
        assert_eq!(verify(&token, SECRET, 2000), None);
    }

    #[test]
    fn a_test_pass_stays_one_after_the_round_trip() {
        let test = TurnPass {
            tester: Some(Uuid::from_u128(4)),
            ..pass()
        };
        assert_eq!(verify(&sign(&test, SECRET), SECRET, 1000), Some(test));
    }

    #[test]
    fn another_secret_a_changed_claim_and_garbage_are_refused() {
        let token = sign(&pass(), SECRET);
        assert_eq!(
            verify(&token, "another-secret-that-is-at-least-32", 1000),
            None
        );
        let other = sign(
            &TurnPass {
                conversation_id: Uuid::from_u128(9),
                ..pass()
            },
            SECRET,
        );
        let spliced = format!(
            "{}.{}",
            other.rsplit_once('.').unwrap().0,
            token.rsplit_once('.').unwrap().1
        );
        assert_eq!(verify(&spliced, SECRET, 1000), None);
        for bad in ["", "vtp1.", "vtp1.a", "vtp1.a.b", "a.b.c"] {
            assert_eq!(verify(bad, SECRET, 1000), None, "{bad}");
        }
    }

    #[test]
    fn a_pass_is_no_session_and_a_session_is_no_pass() {
        let claims = jwt::Claims {
            sub: "u".into(),
            tenant_id: "t".into(),
            profile_id: None,
            org_slug: "acme".into(),
            iat: 1000,
            exp: 2000,
            nbf: None,
            sg: None,
            sid: None,
            act: None,
            las: None,
        };
        assert_eq!(verify(&jwt::sign(&claims, SECRET), SECRET, 1500), None);
        assert!(jwt::verify(&sign(&pass(), SECRET), SECRET, 1500).is_err());
    }
}
