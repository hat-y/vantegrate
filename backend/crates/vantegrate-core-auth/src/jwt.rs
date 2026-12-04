//! HS256 access tokens. Claims follow ADR-0001 D7: `sub` (user id), `tenant_id`, `profile_id`
//! (null until profiles exist, T9), `org_slug`, `iat`, `exp`.
//!
//! Verification is strict: the header must say `alg: HS256` (so `none` and other algorithms are
//! refused), the MAC is compared in constant time, and the token is expired once `now >= exp`
//! (the `jsonwebtoken` rule the TS baseline uses).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub tenant_id: String,
    pub profile_id: Option<String>,
    pub org_slug: String,
    pub iat: u64,
    pub exp: u64,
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
}

#[derive(Serialize, Deserialize)]
struct Header {
    alg: String,
    typ: Option<String>,
}

fn mac(secret: &str) -> HmacSha256 {
    HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length")
}

pub fn sign(claims: &Claims, secret: &str) -> String {
    let header = Header {
        alg: "HS256".into(),
        typ: Some("JWT".into()),
    };
    let signing_input = format!(
        "{}.{}",
        B64.encode(serde_json::to_vec(&header).expect("header serializes")),
        B64.encode(serde_json::to_vec(claims).expect("claims serialize")),
    );
    let mut m = mac(secret);
    m.update(signing_input.as_bytes());
    format!("{signing_input}.{}", B64.encode(m.finalize().into_bytes()))
}

/// Verifies signature, algorithm and expiry against `now` (unix seconds).
pub fn verify(token: &str, secret: &str, now: u64) -> Result<Claims, JwtError> {
    let mut parts = token.split('.');
    let (Some(h), Some(p), Some(s), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(JwtError::Malformed);
    };
    let header: Header = serde_json::from_slice(&B64.decode(h).map_err(|_| JwtError::Malformed)?)
        .map_err(|_| JwtError::Malformed)?;
    if header.alg != "HS256" {
        return Err(JwtError::UnsupportedAlgorithm);
    }
    let signature = B64.decode(s).map_err(|_| JwtError::Malformed)?;
    let mut m = mac(secret);
    m.update(format!("{h}.{p}").as_bytes());
    m.verify_slice(&signature)
        .map_err(|_| JwtError::BadSignature)?;
    let claims: Claims = serde_json::from_slice(&B64.decode(p).map_err(|_| JwtError::Malformed)?)
        .map_err(|_| JwtError::Malformed)?;
    if now >= claims.exp {
        return Err(JwtError::Expired);
    }
    Ok(claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn claims(exp: u64) -> Claims {
        Claims {
            sub: "u".into(),
            tenant_id: "t".into(),
            profile_id: None,
            org_slug: "acme".into(),
            iat: 1000,
            exp,
        }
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
        let none = format!(
            "{}.{}.",
            B64.encode(br#"{"alg":"none"}"#),
            B64.encode(serde_json::to_vec(&claims(2000)).unwrap())
        );
        assert_eq!(
            verify(&none, SECRET, 1500),
            Err(JwtError::UnsupportedAlgorithm)
        );
    }
}
