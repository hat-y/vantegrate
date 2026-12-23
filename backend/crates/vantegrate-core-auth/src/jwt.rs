//! HS256 access tokens on top of the `jsonwebtoken` crate. Claims follow ADR-0001 D7: `sub`
//! (user id), `tenant_id`, `profile_id` (null until profiles exist, T9), `org_slug`, `iat`, `exp`.
//!
//! Verification is strict: only `HS256` is accepted (`none`, `HS512`, `RS256`, ... are refused,
//! so there is no algorithm confusion), the signature is checked by the library, `exp` is a
//! required claim and there is no leeway: the token is expired once `now >= exp`. When a token carries `nbf` it is refused
//! (`NotYetValid`) while `now < nbf`; the claim is optional and we never issue it. The expiry
//! comparison against the caller-supplied `now` is done here (not by the library, which reads the
//! system clock and treats `exp == now` as still valid), so it is deterministic in tests.

use jsonwebtoken::errors::ErrorKind;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub tenant_id: String,
    pub profile_id: Option<String>,
    pub org_slug: String,
    pub iat: u64,
    pub exp: u64,
    /// "Not before": optional, never issued by us, but honored when a token carries it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nbf: Option<u64>,
    /// Session generation of the user when the token was issued (user-admin follow-up). The token
    /// is refused once the user's `session_generation` is above it; a token without the claim
    /// counts as generation 0, so any "close the sessions" event kills it and it cannot bypass one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sg: Option<u64>,
    /// The session (refresh-token family) of the token; a closed one refuses it at once. Absent in
    /// "Ver como" tokens and in those of the API before user sessions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sid: Option<String>,
    /// "Ver como" (login-as L4): the administrator who is acting as `sub`. Absent in every ordinary
    /// token (old tokens stay valid and unaffected); when present, `las` must be present too and
    /// the Principal re-validates both against the database on every request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub act: Option<String>,
    /// Id of the open `login_as_sessions` row this token belongs to (see `act`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub las: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum JwtError {
    #[error("malformed token")]
    Malformed,
    #[error("unsupported algorithm")]
    UnsupportedAlgorithm,
    #[error("bad signature")]
    BadSignature,
    #[error("token expired")]
    Expired,
    #[error("token not valid yet")]
    NotYetValid,
}

fn validation() -> Validation {
    let mut v = Validation::new(Algorithm::HS256);
    v.leeway = 0;
    v.required_spec_claims = std::iter::once("exp".to_string()).collect();
    // Expiry is compared against the caller's `now` in `verify`.
    v.validate_exp = false;
    v.validate_aud = false;
    v
}

/// Signs `claims`. Panics on an empty `secret` (the library refuses empty HMAC keys; the API
/// config requires at least 32 characters, so this is a programming error, not a runtime one).
pub fn sign(claims: &Claims, secret: &str) -> String {
    let key = EncodingKey::from_secret(secret.as_bytes()).expect("JWT secret is not empty");
    encode(&Header::new(Algorithm::HS256), claims, &key)
        .expect("HS256 signing of serializable claims cannot fail")
}

/// Verifies signature, algorithm and expiry against `now` (unix seconds).
pub fn verify(token: &str, secret: &str, now: u64) -> Result<Claims, JwtError> {
    let key = DecodingKey::from_secret(secret.as_bytes()).map_err(|_| JwtError::Malformed)?;
    let data = decode::<Claims>(token, &key, &validation()).map_err(|e| match e.kind() {
        ErrorKind::InvalidAlgorithm => JwtError::UnsupportedAlgorithm,
        ErrorKind::InvalidSignature => JwtError::BadSignature,
        ErrorKind::ExpiredSignature => JwtError::Expired,
        _ => JwtError::Malformed,
    })?;
    if now >= data.claims.exp {
        return Err(JwtError::Expired);
    }
    // `nbf` is optional; when present the token is good from `nbf` on (no leeway), like `exp`
    // is bad from `exp` on. Expiry is reported first.
    if data.claims.nbf.is_some_and(|nbf| now < nbf) {
        return Err(JwtError::NotYetValid);
    }
    Ok(data.claims)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn claims(exp: u64) -> Claims {
        Claims {
            sub: "u".into(),
            tenant_id: "t".into(),
            profile_id: None,
            org_slug: "acme".into(),
            iat: 1000,
            exp,
            nbf: None,
            sg: Some(3),
            sid: None,
            act: None,
            las: None,
        }
    }

    fn unsigned(header: &str, payload: &[u8], signature: &str) -> String {
        format!("{}.{}.{signature}", B64.encode(header), B64.encode(payload))
    }

    #[test]
    fn round_trips_and_serializes_profile_id_as_null() {
        let token = sign(&claims(2000), SECRET);
        assert_eq!(verify(&token, SECRET, 1500).unwrap(), claims(2000));
        let payload = B64.decode(token.split('.').nth(1).unwrap()).unwrap();
        let v: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert!(v["profile_id"].is_null() && v.get("profile_id").is_some());
        assert_eq!(v["org_slug"], "acme");
    }

    #[test]
    fn the_session_generation_round_trips_and_a_token_without_it_still_verifies() {
        let token = sign(&claims(2000), SECRET);
        assert_eq!(verify(&token, SECRET, 1500).unwrap().sg, Some(3));
        let payload = B64.decode(token.split('.').nth(1).unwrap()).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&payload).unwrap()["sg"],
            3
        );
        let bare = sign(
            &Claims {
                sg: None,
                sid: None,
                ..claims(2000)
            },
            SECRET,
        );
        let payload = B64.decode(bare.split('.').nth(1).unwrap()).unwrap();
        assert!(
            serde_json::from_slice::<serde_json::Value>(&payload)
                .unwrap()
                .get("sg")
                .is_none()
        );
        assert_eq!(verify(&bare, SECRET, 1500).unwrap().sg, None);
    }

    #[test]
    fn the_actor_claims_round_trip_and_an_ordinary_token_carries_neither() {
        let viewing = Claims {
            act: Some("admin".into()),
            las: Some("session".into()),
            ..claims(2000)
        };
        let token = sign(&viewing, SECRET);
        let got = verify(&token, SECRET, 1500).unwrap();
        assert_eq!(
            (got.act.as_deref(), got.las.as_deref()),
            (Some("admin"), Some("session"))
        );
        let payload = B64.decode(token.split('.').nth(1).unwrap()).unwrap();
        let v: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(
            (v["act"].as_str(), v["las"].as_str()),
            (Some("admin"), Some("session"))
        );
        // An ordinary token has no such members at all, and a token issued before them verifies.
        let plain = sign(&claims(2000), SECRET);
        let payload = B64.decode(plain.split('.').nth(1).unwrap()).unwrap();
        let v: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert!(v.get("act").is_none() && v.get("las").is_none());
        let old = signed_from_json(
            br#"{"sub":"u","tenant_id":"t","profile_id":null,"org_slug":"a","iat":1,"exp":2000}"#,
        );
        let got = verify(&old, SECRET, 1500).unwrap();
        assert_eq!((got.act, got.las, got.sg), (None, None, None));
    }

    fn signed_from_json(payload: &[u8]) -> String {
        use jsonwebtoken::{EncodingKey, Header, encode};
        let value: serde_json::Value = serde_json::from_slice(payload).unwrap();
        let key = EncodingKey::from_secret(SECRET.as_bytes()).unwrap();
        encode(&Header::new(Algorithm::HS256), &value, &key).unwrap()
    }

    #[test]
    fn is_expired_exactly_at_exp() {
        let token = sign(&claims(2000), SECRET);
        assert!(verify(&token, SECRET, 1999).is_ok());
        assert_eq!(verify(&token, SECRET, 2000), Err(JwtError::Expired));
    }

    #[test]
    fn rejects_other_secrets_tampering_and_garbage() {
        let token = sign(&claims(2000), SECRET);
        assert_eq!(
            verify(&token, "another-secret-that-is-at-least-32-chars", 1500),
            Err(JwtError::BadSignature)
        );
        let mut parts: Vec<&str> = token.split('.').collect();
        let other = sign(
            &Claims {
                sub: "x".into(),
                ..claims(2000)
            },
            SECRET,
        );
        parts[1] = other.split('.').nth(1).unwrap();
        assert_eq!(
            verify(&parts.join("."), SECRET, 1500),
            Err(JwtError::BadSignature)
        );
        for bad in ["", "a.b", "a.b.c.d", "not.a.jwt", "%%%.%%%.%%%"] {
            assert!(verify(bad, SECRET, 1500).is_err(), "{bad}");
        }
    }

    #[test]
    fn refuses_tokens_that_do_not_declare_hs256() {
        let payload = serde_json::to_vec(&claims(2000)).unwrap();
        // `alg: none` is not a known algorithm for the library: refused (as malformed).
        assert_eq!(
            verify(&unsigned(r#"{"alg":"none"}"#, &payload, ""), SECRET, 1500),
            Err(JwtError::Malformed)
        );
    }

    #[test]
    fn refuses_a_validly_signed_hs512_token() {
        let token = encode(
            &Header::new(Algorithm::HS512),
            &claims(2000),
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(
            verify(&token, SECRET, 1500),
            Err(JwtError::UnsupportedAlgorithm)
        );
    }

    #[test]
    fn refuses_an_rs256_header_even_with_an_hmac_signature_over_it() {
        // Classic algorithm confusion: the header claims RS256 while the signature is an HMAC
        // under the shared secret.
        let payload = serde_json::to_vec(&claims(2000)).unwrap();
        let hs256 = sign(&claims(2000), SECRET);
        let signature = hs256.rsplit('.').next().unwrap();
        let token = unsigned(r#"{"alg":"RS256","typ":"JWT"}"#, &payload, signature);
        assert_eq!(
            verify(&token, SECRET, 1500),
            Err(JwtError::UnsupportedAlgorithm)
        );
    }

    fn token_with(extra: serde_json::Value) -> String {
        let mut payload = serde_json::json!({"sub":"u","tenant_id":"t","profile_id":null,"org_slug":"a","iat":1,"exp":2000});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        encode(
            &Header::new(Algorithm::HS256),
            &payload,
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn a_token_that_is_not_valid_yet_is_refused_until_nbf() {
        let token = token_with(serde_json::json!({"nbf": 1600}));
        assert_eq!(verify(&token, SECRET, 1599), Err(JwtError::NotYetValid));
        assert!(verify(&token, SECRET, 1600).is_ok(), "valid exactly at nbf");
        assert!(verify(&token, SECRET, 1999).is_ok());
        assert_eq!(
            verify(&token, SECRET, 2000),
            Err(JwtError::Expired),
            "exp semantics unchanged"
        );
    }

    #[test]
    fn a_future_nbf_beats_nothing_else_and_a_malformed_nbf_is_refused() {
        assert_eq!(
            verify(&token_with(serde_json::json!({"nbf": 5000})), SECRET, 2500),
            Err(JwtError::Expired),
            "an expired token stays expired whatever its nbf"
        );
        assert_eq!(
            verify(
                &token_with(serde_json::json!({"nbf": "soon"})),
                SECRET,
                1500
            ),
            Err(JwtError::Malformed)
        );
    }

    #[test]
    fn tokens_without_nbf_still_verify_and_we_never_emit_one() {
        let token = sign(&claims(2000), SECRET);
        let payload = B64.decode(token.split('.').nth(1).unwrap()).unwrap();
        let v: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert!(v.get("nbf").is_none());
        assert_eq!(verify(&token, SECRET, 1500).unwrap().nbf, None);
    }

    #[test]
    fn a_token_without_iat_is_refused_so_it_cannot_dodge_a_session_revocation() {
        // The per-user "sessions valid after" check compares `iat`; a token that does not carry
        // one must not verify at all (user-admin S4/S5).
        let token = encode(
            &Header::new(Algorithm::HS256),
            &serde_json::json!({"sub":"u","tenant_id":"t","profile_id":null,"org_slug":"a","exp":2000}),
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(verify(&token, SECRET, 1500), Err(JwtError::Malformed));
    }

    #[test]
    fn a_token_without_exp_is_refused() {
        let token = encode(
            &Header::new(Algorithm::HS256),
            &serde_json::json!({"sub":"u","tenant_id":"t","profile_id":null,"org_slug":"a","iat":1}),
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(verify(&token, SECRET, 1500), Err(JwtError::Malformed));
    }
}
