//! Encryption of per-tenant channel secrets (T69, ADR-0001 D53): AES-256-GCM (RustCrypto
//! `aes-gcm`, pure Rust, no OpenSSL) under a master key held only in the environment.
//!
//! * `CHANNEL_SECRETS_KEY`: base64 of exactly 32 bytes. Unset or empty = integrations "not
//!   configured" ([`SecretKeys::from_lookup`] returns `None`; the API answers 503 when a secret
//!   is needed). Set but malformed = a startup error, never a silent fallback.
//! * `CHANNEL_SECRETS_KEY_ID`: label stored next to each ciphertext (default `v1`).
//! * `CHANNEL_SECRETS_PREVIOUS_KEYS`: optional `id=base64,id2=base64` of retired keys, still
//!   accepted for decryption. Rotation: add the new key as current with a new id, move the old
//!   one here, redeploy; a secret is re-sealed under the current key the next time it is written
//!   (PUT). Remove a previous key only once no row names its `key_id`.
//!
//! Every ciphertext has a fresh random 96-bit nonce and the associated data
//! `tenant_id|provider|kind`: moving a row to another tenant, provider or kind makes decryption
//! fail (authentication error) instead of handing one tenant's secret to another.
//! Nothing here implements `Debug`/`Display` with key or secret material.

use std::collections::HashMap;
use std::fmt;

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use uuid::Uuid;

pub const KEY_ENV: &str = "CHANNEL_SECRETS_KEY";
pub const KEY_ID_ENV: &str = "CHANNEL_SECRETS_KEY_ID";
pub const PREVIOUS_KEYS_ENV: &str = "CHANNEL_SECRETS_PREVIOUS_KEYS";
pub const DEFAULT_KEY_ID: &str = "v1";
const KEY_LEN: usize = 32;
pub const NONCE_LEN: usize = 12;
/// Characters shown as the fingerprint of a secret.
pub const FINGERPRINT_LEN: usize = 4;

/// The master key configuration is unusable. Never carries the offending value.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("invalid {name}: {reason}")]
pub struct SecretsConfigError {
    pub name: &'static str,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SecretsError {
    #[error("channel secret could not be sealed")]
    Seal,
    /// Wrong key, unknown key id, tampered data or a ciphertext moved to another tenant/kind.
    #[error("channel secret could not be opened")]
    Open,
}

/// A decrypted secret. Redacted in `Debug`; read it with [`Self::expose`] only where it is used.
#[derive(Clone, PartialEq, Eq)]
pub struct ChannelSecret(String);

impl ChannelSecret {
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    /// The last [`FINGERPRINT_LEN`] characters: the only part that is ever displayed.
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.0)
    }
}

impl fmt::Debug for ChannelSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ChannelSecret(***)")
    }
}

/// Last [`FINGERPRINT_LEN`] characters of `value`.
pub fn fingerprint(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    chars[chars.len().saturating_sub(FINGERPRINT_LEN)..]
        .iter()
        .collect()
}

/// An encrypted secret as stored in `channel_credentials`.
#[derive(Clone, PartialEq, Eq)]
pub struct Sealed {
    pub ciphertext: Vec<u8>,
    pub nonce: Vec<u8>,
    pub key_id: String,
}

impl fmt::Debug for Sealed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Sealed(key_id={}, ***)", self.key_id)
    }
}

struct KeyEntry {
    id: String,
    cipher: Aes256Gcm,
}

/// The master keys: the current one seals, any configured one opens.
pub struct SecretKeys {
    current: String,
    keys: HashMap<String, KeyEntry>,
}

impl fmt::Debug for SecretKeys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SecretKeys(current={}, ***)", self.current)
    }
}

fn bad(name: &'static str, reason: &str) -> SecretsConfigError {
    SecretsConfigError {
        name,
        reason: reason.to_string(),
    }
}

fn valid_key_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn entry(name: &'static str, id: &str, b64: &str) -> Result<KeyEntry, SecretsConfigError> {
    if !valid_key_id(id) {
        return Err(bad(
            name,
            "key id must be 1-32 characters of letters, digits, '.', '_' or '-'",
        ));
    }
    let raw = STANDARD
        .decode(b64.trim())
        .map_err(|_| bad(name, "must be base64"))?;
    if raw.len() != KEY_LEN {
        return Err(bad(name, "must decode to exactly 32 bytes"));
    }
    let cipher = Aes256Gcm::new_from_slice(&raw).map_err(|_| bad(name, "unusable key"))?;
    Ok(KeyEntry {
        id: id.to_string(),
        cipher,
    })
}

impl SecretKeys {
    /// Reads the environment through `get`. `Ok(None)` = no `CHANNEL_SECRETS_KEY`: integrations
    /// are not configured. A malformed key, key id or previous-key list is an error.
    pub fn from_lookup(
        get: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, SecretsConfigError> {
        let Some(key) = get(KEY_ENV).filter(|v| !v.trim().is_empty()) else {
            return Ok(None);
        };
        let id = get(KEY_ID_ENV)
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_KEY_ID.to_string());
        let current = entry(KEY_ENV, &id, &key)?;
        let mut keys = HashMap::new();
        let current_id = current.id.clone();
        keys.insert(current_id.clone(), current);
        for part in get(PREVIOUS_KEYS_ENV)
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            let (pid, pkey) = part
                .split_once('=')
                .ok_or_else(|| bad(PREVIOUS_KEYS_ENV, "expected id=base64 pairs"))?;
            let prev = entry(PREVIOUS_KEYS_ENV, pid.trim(), pkey)?;
            if keys.contains_key(&prev.id) {
                return Err(bad(PREVIOUS_KEYS_ENV, "key ids must be unique"));
            }
            keys.insert(prev.id.clone(), prev);
        }
        Ok(Some(Self {
            current: current_id,
            keys,
        }))
    }

    pub fn current_key_id(&self) -> &str {
        &self.current
    }

    /// Encrypts `plaintext` for `(tenant, provider, kind)` under the current key.
    pub fn seal(
        &self,
        tenant: Uuid,
        provider: &str,
        kind: &str,
        plaintext: &str,
    ) -> Result<Sealed, SecretsError> {
        let key = &self.keys[&self.current];
        // Fresh 96-bit nonce from the OS CSPRNG.
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let aad = aad(tenant, provider, kind);
        let ciphertext = key
            .cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| SecretsError::Seal)?;
        Ok(Sealed {
            ciphertext,
            nonce: nonce.as_slice().to_vec(),
            key_id: key.id.clone(),
        })
    }

    /// Decrypts a stored secret; it must belong to exactly `(tenant, provider, kind)`.
    pub fn open(
        &self,
        tenant: Uuid,
        provider: &str,
        kind: &str,
        sealed: &Sealed,
    ) -> Result<ChannelSecret, SecretsError> {
        let key = self.keys.get(&sealed.key_id).ok_or(SecretsError::Open)?;
        if sealed.nonce.len() != NONCE_LEN {
            return Err(SecretsError::Open);
        }
        let aad = aad(tenant, provider, kind);
        let plain = key
            .cipher
            .decrypt(
                Nonce::from_slice(&sealed.nonce),
                Payload {
                    msg: &sealed.ciphertext,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| SecretsError::Open)?;
        String::from_utf8(plain)
            .map(ChannelSecret)
            .map_err(|_| SecretsError::Open)
    }
}

fn aad(tenant: Uuid, provider: &str, kind: &str) -> String {
    format!("{tenant}|{provider}|{kind}")
}

#[cfg(test)]
mod tests {
    use super::*;

    // Obviously fake test keys (never real).
    const KEY_A: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    const KEY_B: &str = "H/4d/Bv6Gfgd9hX0E/IQDw4NDAsKCQgHBgUEAwIBAAA=";

    fn lookup(pairs: &[(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<&str, &str> = pairs.iter().copied().collect();
        move |k| map.get(k).map(|v| v.to_string())
    }

    fn keys(pairs: &[(&'static str, &'static str)]) -> SecretKeys {
        SecretKeys::from_lookup(lookup(pairs)).unwrap().unwrap()
    }

    #[test]
    fn key_decodes_to_32_bytes() {
        assert_eq!(STANDARD.decode(KEY_A).unwrap().len(), 32);
        assert_eq!(STANDARD.decode(KEY_B).unwrap().len(), 32);
    }

    #[test]
    fn roundtrip_returns_the_plaintext_and_never_stores_it() {
        let k = keys(&[(KEY_ENV, KEY_A)]);
        let tenant = Uuid::now_v7();
        let secret = "EAAG-fake-access-token-0001";
        let sealed = k
            .seal(tenant, "meta_cloud", "access_token", secret)
            .unwrap();
        assert_eq!(sealed.key_id, "v1");
        assert_eq!(sealed.nonce.len(), NONCE_LEN);
        assert_eq!(sealed.ciphertext.len(), secret.len() + 16);
        assert!(
            !sealed
                .ciphertext
                .windows(secret.len())
                .any(|w| w == secret.as_bytes()),
            "ciphertext must not contain the plaintext"
        );
        let opened = k
            .open(tenant, "meta_cloud", "access_token", &sealed)
            .unwrap();
        assert_eq!(opened.expose(), secret);
        assert_eq!(opened.fingerprint(), "0001");
    }

    #[test]
    fn each_seal_uses_a_fresh_nonce() {
        let k = keys(&[(KEY_ENV, KEY_A)]);
        let t = Uuid::now_v7();
        let a = k.seal(t, "meta_cloud", "app_secret", "same-value").unwrap();
        let b = k.seal(t, "meta_cloud", "app_secret", "same-value").unwrap();
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.ciphertext, b.ciphertext);
    }

    #[test]
    fn a_ciphertext_cannot_move_to_another_tenant_provider_or_kind() {
        let k = keys(&[(KEY_ENV, KEY_A)]);
        let (t1, t2) = (Uuid::now_v7(), Uuid::now_v7());
        let sealed = k
            .seal(t1, "meta_cloud", "access_token", "fake-token-9999")
            .unwrap();
        assert_eq!(
            k.open(t2, "meta_cloud", "access_token", &sealed)
                .unwrap_err(),
            SecretsError::Open,
            "other tenant"
        );
        assert_eq!(
            k.open(t1, "meta_cloud", "app_secret", &sealed).unwrap_err(),
            SecretsError::Open,
            "other kind"
        );
        assert_eq!(
            k.open(t1, "other", "access_token", &sealed).unwrap_err(),
            SecretsError::Open,
            "other provider"
        );
        assert!(k.open(t1, "meta_cloud", "access_token", &sealed).is_ok());
    }

    #[test]
    fn a_wrong_key_or_tampered_data_fails() {
        let a = keys(&[(KEY_ENV, KEY_A)]);
        let b = keys(&[(KEY_ENV, KEY_B)]);
        let t = Uuid::now_v7();
        let sealed = a
            .seal(t, "meta_cloud", "verify_token", "fake-verify-1234")
            .unwrap();
        assert_eq!(
            b.open(t, "meta_cloud", "verify_token", &sealed)
                .unwrap_err(),
            SecretsError::Open
        );
        let mut flipped = sealed.clone();
        flipped.ciphertext[0] ^= 1;
        assert!(a.open(t, "meta_cloud", "verify_token", &flipped).is_err());
        let mut short = sealed.clone();
        short.nonce.pop();
        assert!(a.open(t, "meta_cloud", "verify_token", &short).is_err());
        let mut unknown = sealed;
        unknown.key_id = "v9".into();
        assert!(a.open(t, "meta_cloud", "verify_token", &unknown).is_err());
    }

    #[test]
    fn no_key_means_not_configured_and_a_bad_key_is_an_error() {
        assert!(SecretKeys::from_lookup(lookup(&[])).unwrap().is_none());
        assert!(
            SecretKeys::from_lookup(lookup(&[(KEY_ENV, "  ")]))
                .unwrap()
                .is_none()
        );
        for (bad_key, why) in [
            ("not base64 !!!", "not base64"),
            (
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
                "unpadded 31.9 bytes",
            ),
            ("AAEC", "too short"),
            ("", "empty is 'not configured', checked above"),
        ] {
            if bad_key.is_empty() {
                continue;
            }
            let err = SecretKeys::from_lookup(lookup(&[(KEY_ENV, bad_key)])).unwrap_err();
            assert_eq!(err.name, KEY_ENV, "{why}");
            assert!(!err.to_string().contains(bad_key), "{why}: value echoed");
        }
        let err = SecretKeys::from_lookup(lookup(&[(KEY_ENV, KEY_A), (KEY_ID_ENV, "bad id!")]))
            .unwrap_err();
        assert_eq!(err.name, KEY_ENV);
    }

    #[test]
    fn rotation_opens_old_rows_and_seals_with_the_current_key() {
        let old = keys(&[(KEY_ENV, KEY_A)]);
        let t = Uuid::now_v7();
        let sealed = old
            .seal(t, "meta_cloud", "app_secret", "fake-app-secret-aaaa")
            .unwrap();
        assert_eq!(sealed.key_id, "v1");

        let prev = format!("v1={KEY_A}");
        let prev: &'static str = Box::leak(prev.into_boxed_str());
        let rotated = keys(&[
            (KEY_ENV, KEY_B),
            (KEY_ID_ENV, "v2"),
            (PREVIOUS_KEYS_ENV, prev),
        ]);
        assert_eq!(rotated.current_key_id(), "v2");
        assert_eq!(
            rotated
                .open(t, "meta_cloud", "app_secret", &sealed)
                .unwrap()
                .expose(),
            "fake-app-secret-aaaa"
        );
        let fresh = rotated
            .seal(t, "meta_cloud", "app_secret", "x-secret-bbbb")
            .unwrap();
        assert_eq!(fresh.key_id, "v2");
        assert!(old.open(t, "meta_cloud", "app_secret", &fresh).is_err());

        for bad_prev in ["v1", "v1=nope", "v2=AAEC"] {
            let r = SecretKeys::from_lookup(lookup(&[
                (KEY_ENV, KEY_B),
                (KEY_ID_ENV, "v2"),
                (PREVIOUS_KEYS_ENV, bad_prev),
            ]));
            assert_eq!(r.unwrap_err().name, PREVIOUS_KEYS_ENV, "{bad_prev}");
        }
        let dup = format!("v2={KEY_A}");
        let dup: &'static str = Box::leak(dup.into_boxed_str());
        assert!(
            SecretKeys::from_lookup(lookup(&[
                (KEY_ENV, KEY_B),
                (KEY_ID_ENV, "v2"),
                (PREVIOUS_KEYS_ENV, dup),
            ]))
            .is_err(),
            "previous id equal to the current id"
        );
    }

    #[test]
    fn debug_output_hides_keys_and_secrets() {
        let k = keys(&[(KEY_ENV, KEY_A)]);
        assert!(!format!("{k:?}").contains(KEY_A));
        let s = ChannelSecret::new("fake-secret-value".into());
        assert!(!format!("{s:?}").contains("fake-secret"));
        assert_eq!(fingerprint("ab"), "ab");
        assert_eq!(fingerprint("abcdefgh"), "efgh");
    }
}
