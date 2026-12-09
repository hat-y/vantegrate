//! n8n provider gate primitives (T36, ADR-0001 D42): bearer token + optional HMAC over the raw
//! body. No HTTP and no I/O: the caller passes the header values, the body and the clock.
//!
//! Mirrors `braviktools-back` `src/lib/provider-gate.ts` (bearer, lines 83-91; HMAC branch,
//! 109-141) and `src/lib/webhookHmac.ts` (`verifyWebhookHmac`, lines 44-122). Differences are
//! deliberate and listed in ADR-0001 D42: constant-time bearer comparison, no
//! `N8N_AUTH_BYPASS`, HMAC over the raw bytes received, strict timestamp/hex parsing.

use std::fmt;

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// `webhookHmac.ts:21` `DEFAULT_TIMESTAMP_TOLERANCE_S`.
pub const DEFAULT_HMAC_TOLERANCE_SECS: u64 = 300;
/// `env.ts` `N8N_PROVIDER_TOKEN: z.string().min(20)`.
pub const MIN_PROVIDER_TOKEN_LEN: usize = 20;
/// `env.ts` `N8N_PROVIDER_HMAC_KEY: z.string().min(32)` hex chars (>= 16 raw bytes).
pub const MIN_HMAC_KEY_HEX_LEN: usize = 32;

/// Why a provider call was refused. The HTTP answer is always the same 401; the code is for logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateFailure {
    /// No `N8N_PROVIDER_TOKEN` configured: nothing can pass (fail closed).
    NotConfigured,
    /// Missing, malformed or wrong `Authorization: Bearer` (TS: one 401 for all three).
    InvalidToken,
    MissingTimestamp,
    MalformedTimestamp,
    TimestampExpired,
    MissingSignature,
    MalformedSignature,
    TimestampMismatch,
    SignatureMismatch,
}

impl GateFailure {
    /// Machine code for logs; the HMAC ones are the TS `verifyWebhookHmac` codes.
    pub fn code(self) -> &'static str {
        match self {
            Self::NotConfigured => "PROVIDER_NOT_CONFIGURED",
            Self::InvalidToken => "INVALID_TOKEN",
            Self::MissingTimestamp => "MISSING_TIMESTAMP_HEADER",
            Self::MalformedTimestamp => "MALFORMED_TIMESTAMP_HEADER",
            Self::TimestampExpired => "HMAC_TIMESTAMP_EXPIRED",
            Self::MissingSignature => "MISSING_SIGNATURE_HEADER",
            Self::MalformedSignature => "MALFORMED_SIGNATURE_HEADER",
            Self::TimestampMismatch => "HMAC_TIMESTAMP_MISMATCH",
            Self::SignatureMismatch => "HMAC_SIGNATURE_MISMATCH",
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum GateConfigError {
    #[error("provider token must be at least {MIN_PROVIDER_TOKEN_LEN} characters")]
    TokenTooShort,
    #[error("HMAC key must be hex with at least {MIN_HMAC_KEY_HEX_LEN} characters")]
    InvalidHmacKey,
}

/// Secrets of the gate; `Debug` never prints them.
#[derive(Clone, Default)]
pub struct ProviderGateConfig {
    token: Option<Vec<u8>>,
    hmac_key: Option<Vec<u8>>,
    tolerance_secs: u64,
}

impl fmt::Debug for ProviderGateConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderGateConfig")
            .field("token", &self.token.as_ref().map(|_| "***"))
            .field("hmac_key", &self.hmac_key.as_ref().map(|_| "***"))
            .field("tolerance_secs", &self.tolerance_secs)
            .finish()
    }
}

impl ProviderGateConfig {
    /// `token` absent -> the gate refuses everything. `hmac_hex_key` absent -> bearer only
    /// (TS: "when absent, only the bearer token gate applies").
    pub fn new(
        token: Option<&str>,
        hmac_hex_key: Option<&str>,
        tolerance_secs: u64,
    ) -> Result<Self, GateConfigError> {
        if token.is_some_and(|t| t.len() < MIN_PROVIDER_TOKEN_LEN) {
            return Err(GateConfigError::TokenTooShort);
        }
        let hmac_key = match hmac_hex_key {
            None => None,
            Some(hex) if hex.len() < MIN_HMAC_KEY_HEX_LEN => {
                return Err(GateConfigError::InvalidHmacKey);
            }
            Some(hex) => Some(decode_hex(hex).ok_or(GateConfigError::InvalidHmacKey)?),
        };
        Ok(Self {
            token: token.map(|t| t.as_bytes().to_vec()),
            hmac_key,
            tolerance_secs,
        })
    }

    pub fn is_configured(&self) -> bool {
        self.token.is_some()
    }

    pub fn requires_hmac(&self) -> bool {
        self.hmac_key.is_some()
    }

    /// Bearer step (`provider-gate.ts:83-91`): `Bearer ` prefix (case-sensitive), then the rest
    /// trimmed, must equal the token. Compared in constant time (TS used `!==`).
    pub fn verify_bearer(&self, authorization: Option<&str>) -> Result<(), GateFailure> {
        let Some(token) = &self.token else {
            return Err(GateFailure::NotConfigured);
        };
        let presented = authorization
            .and_then(|h| h.strip_prefix("Bearer "))
            .map(str::trim)
            .unwrap_or("");
        // Hash both sides so the comparison is over equal-length digests.
        let a = Sha256::digest(presented.as_bytes());
        let b = Sha256::digest(token);
        if !presented.is_empty() && bool::from(a.ct_eq(&b)) {
            Ok(())
        } else {
            Err(GateFailure::InvalidToken)
        }
    }

    /// HMAC step; a no-op when no key is configured (`provider-gate.ts:109`). Order of checks as
    /// `verifyWebhookHmac`: timestamp present, parsed, in window; signature present, parsed,
    /// timestamp equal to the header; then the MAC. The MAC covers the body only (as TS).
    pub fn verify_hmac(
        &self,
        signature: Option<&str>,
        timestamp: Option<&str>,
        body: &[u8],
        now_unix: u64,
    ) -> Result<(), GateFailure> {
        let Some(key) = &self.hmac_key else {
            return Ok(());
        };
        let timestamp = timestamp.ok_or(GateFailure::MissingTimestamp)?;
        let ts = parse_unix(timestamp).ok_or(GateFailure::MalformedTimestamp)?;
        if now_unix.abs_diff(ts) > self.tolerance_secs {
            return Err(GateFailure::TimestampExpired);
        }
        let signature = signature.ok_or(GateFailure::MissingSignature)?;
        let (mut sig_ts, mut sig_hex) = (None, None);
        for part in signature.split(',') {
            match part.trim().split_once('=') {
                Some(("t", v)) => sig_ts = Some(v),
                Some(("v1", v)) => sig_hex = Some(v),
                _ => {}
            }
        }
        let (Some(sig_ts), Some(sig_hex)) = (sig_ts, sig_hex) else {
            return Err(GateFailure::MalformedSignature);
        };
        if sig_ts.is_empty() || sig_hex.is_empty() {
            return Err(GateFailure::MalformedSignature);
        }
        if sig_ts != timestamp {
            return Err(GateFailure::TimestampMismatch);
        }
        let Some(expected) = decode_hex(sig_hex) else {
            return Err(GateFailure::SignatureMismatch);
        };
        let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
        mac.update(body);
        // `verify_slice` compares in constant time and rejects a wrong length.
        mac.verify_slice(&expected)
            .map_err(|_| GateFailure::SignatureMismatch)
    }
}

/// Unix seconds as plain ASCII digits, greater than zero. Stricter than JS `Number()` (which
/// also takes `1e9`, `0x10`, spaces): n8n signs integers, and the signature must repeat the
/// header byte for byte anyway.
fn parse_unix(s: &str) -> Option<u64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<u64>().ok().filter(|n| *n > 0)
}

fn decode_hex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.is_ascii() {
        return None;
    }
    s.as_bytes()
        .chunks(2)
        .map(|p| Some((nibble(p[0])? << 4) | nibble(p[1])?))
        .collect()
}

fn nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Known-answer vector produced with the TS algorithm (`webhookHmac.ts:111`,
    // `crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(body))`):
    //   node -e 'crypto.createHmac("sha256", Buffer.from(KEY,"hex")).update(BODY).digest("hex")'
    const KEY: &str = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
    const BODY: &[u8] = br#"{"sessionId":"abc","text":"hola"}"#;
    const SIG: &str = "083bcf74e6a05a90168e369f9ab33beef4807cec21745d43a5f033cc399dd2df";
    const TS: u64 = 1_700_000_000;
    const TOKEN: &str = "provider-token-0123456789abcdef";

    fn gate() -> ProviderGateConfig {
        ProviderGateConfig::new(Some(TOKEN), Some(KEY), DEFAULT_HMAC_TOLERANCE_SECS).unwrap()
    }

    fn header(ts: u64, sig: &str) -> String {
        format!("t={ts},v1={sig}")
    }

    fn hmac(sig: &str, ts: &str, body: &[u8], now: u64) -> Result<(), GateFailure> {
        gate().verify_hmac(Some(sig), Some(ts), body, now)
    }

    #[test]
    fn the_ts_known_answer_vector_verifies() {
        let ts = TS.to_string();
        assert_eq!(hmac(&header(TS, SIG), &ts, BODY, TS), Ok(()));
        assert_eq!(hmac(&header(TS, SIG), &ts, BODY, TS + 300), Ok(()));
        assert_eq!(hmac(&header(TS, SIG), &ts, BODY, TS - 300), Ok(()));
    }

    #[test]
    fn a_tampered_body_or_signature_is_a_mismatch() {
        let ts = TS.to_string();
        let tampered = br#"{"sessionId":"abc","text":"hola!"}"#;
        assert_eq!(
            hmac(&header(TS, SIG), &ts, tampered, TS),
            Err(GateFailure::SignatureMismatch)
        );
        let mut flipped = SIG.to_string();
        flipped.replace_range(0..1, "1");
        assert_eq!(
            hmac(&header(TS, &flipped), &ts, BODY, TS),
            Err(GateFailure::SignatureMismatch)
        );
        // Truncated signature (TS: length differs -> mismatch) and non-hex garbage.
        assert_eq!(
            hmac(&header(TS, &SIG[..60]), &ts, BODY, TS),
            Err(GateFailure::SignatureMismatch)
        );
        assert_eq!(
            hmac(&header(TS, "zz"), &ts, BODY, TS),
            Err(GateFailure::SignatureMismatch)
        );
    }

    #[test]
    fn a_wrong_key_is_a_mismatch() {
        let other = "b".repeat(64);
        let g = ProviderGateConfig::new(Some(TOKEN), Some(&other), 300).unwrap();
        assert_eq!(
            g.verify_hmac(Some(&header(TS, SIG)), Some(&TS.to_string()), BODY, TS),
            Err(GateFailure::SignatureMismatch)
        );
    }

    #[test]
    fn timestamps_outside_the_window_are_expired_both_ways() {
        let ts = TS.to_string();
        assert_eq!(
            hmac(&header(TS, SIG), &ts, BODY, TS + 301),
            Err(GateFailure::TimestampExpired)
        );
        assert_eq!(
            hmac(&header(TS, SIG), &ts, BODY, TS - 301),
            Err(GateFailure::TimestampExpired)
        );
    }

    #[test]
    fn missing_and_malformed_headers_have_their_codes() {
        let g = gate();
        let h = header(TS, SIG);
        let ts = TS.to_string();
        assert_eq!(
            g.verify_hmac(Some(&h), None, BODY, TS),
            Err(GateFailure::MissingTimestamp)
        );
        for bad in ["", "abc", "0", "-5", "1e9", "0x10", " 1700000000", "1.5"] {
            assert_eq!(
                g.verify_hmac(Some(&h), Some(bad), BODY, TS),
                Err(GateFailure::MalformedTimestamp),
                "timestamp {bad:?}"
            );
        }
        assert_eq!(
            g.verify_hmac(None, Some(&ts), BODY, TS),
            Err(GateFailure::MissingSignature)
        );
        for bad in ["", "garbage", "t=1700000000", "v1=abcd", "t=,v1="] {
            assert_eq!(
                g.verify_hmac(Some(bad), Some(&ts), BODY, TS),
                Err(GateFailure::MalformedSignature),
                "signature {bad:?}"
            );
        }
    }

    #[test]
    fn the_signature_timestamp_must_equal_the_header_byte_for_byte() {
        // Header splicing: a valid signature line for another timestamp.
        let other = (TS + 1).to_string();
        assert_eq!(
            hmac(&header(TS, SIG), &other, BODY, TS),
            Err(GateFailure::TimestampMismatch)
        );
    }

    #[test]
    fn the_signature_line_tolerates_spaces_and_either_member_order() {
        let ts = TS.to_string();
        let spaced = format!("v1={SIG}, t={TS}");
        assert_eq!(hmac(&spaced, &ts, BODY, TS), Ok(()));
    }

    #[test]
    fn without_a_key_the_hmac_step_is_a_no_op() {
        let g = ProviderGateConfig::new(Some(TOKEN), None, 300).unwrap();
        assert!(!g.requires_hmac());
        assert_eq!(g.verify_hmac(None, None, b"anything", TS), Ok(()));
    }

    #[test]
    fn the_bearer_must_match_the_token_exactly() {
        let g = gate();
        assert_eq!(g.verify_bearer(Some(&format!("Bearer {TOKEN}"))), Ok(()));
        // TS trims after the prefix (`provider-gate.ts:82`).
        assert_eq!(g.verify_bearer(Some(&format!("Bearer  {TOKEN} "))), Ok(()));
        for bad in [
            None,
            Some(""),
            Some("Bearer "),
            Some("Bearer"),
            Some(TOKEN),
            Some("bearer provider-token-0123456789abcdef"),
            Some("Basic provider-token-0123456789abcdef"),
            Some("Bearer provider-token-0123456789abcdeg"),
            Some("Bearer provider-token-0123456789abcde"),
            Some("Bearer provider-token-0123456789abcdefX"),
        ] {
            assert_eq!(
                g.verify_bearer(bad),
                Err(GateFailure::InvalidToken),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn an_unconfigured_gate_refuses_everything() {
        let g = ProviderGateConfig::new(None, Some(KEY), 300).unwrap();
        assert!(!g.is_configured());
        assert_eq!(
            g.verify_bearer(Some("Bearer anything-at-all-0123456789")),
            Err(GateFailure::NotConfigured)
        );
        assert_eq!(g.verify_bearer(None), Err(GateFailure::NotConfigured));
    }

    #[test]
    fn invalid_secrets_are_a_configuration_error_and_never_printed() {
        assert_eq!(
            ProviderGateConfig::new(Some("short"), None, 300).unwrap_err(),
            GateConfigError::TokenTooShort
        );
        for bad in ["a1b2", &"g".repeat(32), &"a".repeat(33)] {
            assert_eq!(
                ProviderGateConfig::new(Some(TOKEN), Some(bad), 300).unwrap_err(),
                GateConfigError::InvalidHmacKey,
                "{bad}"
            );
        }
        let shown = format!("{:?}", gate());
        assert!(!shown.contains(TOKEN) && !shown.contains(KEY), "{shown}");
    }
}
