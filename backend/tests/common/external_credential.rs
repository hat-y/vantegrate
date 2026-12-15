//! A tenant's OpenRouter credential written straight into `external_credentials` with the superuser
//! connection, sealed the way the server seals it (same master key as `run-rust.sh`:
//! `CHANNEL_SECRETS_KEY_FAKE`). Suites that only need "this tenant has its own key" use it instead of
//! the API (the API validates against OpenRouter, which their stand-ins may not answer).
#![allow(dead_code)] // each suite uses a different part

use sqlx::PgPool;
use uuid::Uuid;
use vantegrate_core_store::secrets::{SecretKeys, fingerprint};

/// Obviously fake master key (base64 of 32 bytes), the one `run-rust.sh` gives the servers.
const MASTER_KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

/// The key `run-rust.sh` gives the servers as `CHAT_OPENROUTER_KEY` (the platform's).
pub const PLATFORM_KEY: &str = "openrouter-key-for-rust-tests-0123";

/// Replaces the tenant's OpenRouter credential with `secret`.
pub async fn store_openrouter(pool: &PgPool, tenant: Uuid, secret: &str) {
    let keys = SecretKeys::from_lookup(|k| (k == "CHANNEL_SECRETS_KEY").then(|| MASTER_KEY.into()))
        .unwrap()
        .unwrap();
    let sealed = keys.seal(tenant, "openrouter", "api_key", secret).unwrap();
    let actor: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 LIMIT 1")
        .bind(tenant)
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO external_credentials \
           (tenant_id, provider, label, ciphertext, nonce, key_id, last4, validated_at, \
            created_by, updated_by) \
         VALUES ($1, 'openrouter', 'OpenRouter', $2, $3, $4, $5, now(), $6, $6) \
         ON CONFLICT (tenant_id, provider) DO UPDATE SET \
           ciphertext = EXCLUDED.ciphertext, nonce = EXCLUDED.nonce, key_id = EXCLUDED.key_id, \
           last4 = EXCLUDED.last4",
    )
    .bind(tenant)
    .bind(&sealed.ciphertext)
    .bind(&sealed.nonce)
    .bind(&sealed.key_id)
    .bind(fingerprint(secret))
    .bind(actor)
    .execute(pool)
    .await
    .unwrap();
}

/// The tenant goes back to the platform's key.
pub async fn clear(pool: &PgPool, tenant: Uuid) {
    sqlx::query("DELETE FROM external_credentials WHERE tenant_id = $1")
        .bind(tenant)
        .execute(pool)
        .await
        .unwrap();
}

/// Makes the tenant's stored OpenRouter credential unreadable: one ciphertext byte flipped, as the
/// database owner (AES-GCM rejects it). Panics when the tenant has none.
pub async fn corrupt(pool: &PgPool, tenant: Uuid) {
    let done = sqlx::query(
        "UPDATE external_credentials \
         SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 255) \
         WHERE tenant_id = $1 AND provider = 'openrouter'",
    )
    .bind(tenant)
    .execute(pool)
    .await
    .unwrap();
    assert_eq!(
        done.rows_affected(),
        1,
        "the tenant has a credential to corrupt"
    );
}
