//! External credentials (S12 of vantios-knowledge, migration 0069): `external_credentials`
//! forces RLS with the policy pair and minimal grants, a tenant never sees or writes another
//! tenant's row, the table holds ciphertext only (the same cipher and master key as the channel
//! credentials), a ciphertext cannot be opened for another tenant, the audit rows carry the last
//! four characters and nothing else, and removing the key really deletes it. Every write rolls back
//! on drop (the store transaction is never committed), so the shared tenants keep working.

use super::*;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::secrets::{Sealed, SecretKeys, SecretsError};

// Obviously fake master keys (base64 of 32 bytes), never real ones.
const KEY_A: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const KEY_B: &str = "H/4d/Bv6Gfgd9hX0E/IQDw4NDAsKCQgHBgUEAwIBAAA=";
const FAKE_KEY: &str = "sk-or-v1-FAKE-tenant-key-for-rls-tests-WXYZ";

fn keys(key: &'static str) -> SecretKeys {
    SecretKeys::from_lookup(|k| (k == "CHANNEL_SECRETS_KEY").then(|| key.to_string()))
        .unwrap()
        .unwrap()
}

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    (store, acme, globex)
}

async fn a_user(store: &Store, tenant: &TenantContext) -> Uuid {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_table_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.external_credentials'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'external_credentials' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("DELETE", true),
        ("UPDATE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.external_credentials', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "table {privilege}");
    }
    for (column, expected) in [
        ("ciphertext", true),
        ("nonce", true),
        ("key_id", true),
        ("last4", true),
        ("label", true),
        ("auth_type", true),
        ("header_name", true),
        ("username", true),
        ("base_url", true),
        ("validated_at", true),
        ("updated_at", true),
        ("updated_by", true),
        ("tenant_id", false),
        ("provider", false),
        ("created_at", false),
        ("created_by", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.external_credentials', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_key_is_stored_as_ciphertext_only_and_another_tenant_cannot_read_or_open_it() {
    let (store, acme, globex) = stores().await;
    let actor = a_user(&store, &acme).await;
    let k = keys(KEY_A);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let status = tx
        .put_external_credential(&k, "openrouter", "Clave", FAKE_KEY, actor)
        .await
        .unwrap();
    assert_eq!(status.last4, "WXYZ");
    assert_eq!(
        tx.external_credential_statuses().await.unwrap()[0].last4,
        "WXYZ"
    );
    assert_eq!(
        tx.load_external_credential(&k, "openrouter")
            .await
            .unwrap()
            .unwrap()
            .expose(),
        FAKE_KEY
    );

    // What the table holds: no plaintext anywhere in the row.
    let (ciphertext, nonce, key_id): (Vec<u8>, Vec<u8>, String) = sqlx::query_as(
        "SELECT ciphertext, nonce, key_id FROM external_credentials WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(
        !ciphertext
            .windows(FAKE_KEY.len())
            .any(|w| w == FAKE_KEY.as_bytes()),
        "ciphertext must not contain the key"
    );
    let as_text: String = sqlx::query_scalar(
        "SELECT t::text FROM external_credentials t WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(!as_text.contains("FAKE-tenant-key"), "{as_text}");

    // Globex: sees no row, cannot update or delete it, and cannot write a row naming acme.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(globex.id().to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's key");
    let updated =
        sqlx::query("UPDATE external_credentials SET last4 = 'ZZZZ' WHERE provider = 'openrouter'")
            .execute(&mut *tx)
            .await
            .unwrap();
    assert_eq!(updated.rows_affected(), 0);
    let deleted = sqlx::query("DELETE FROM external_credentials WHERE provider = 'openrouter'")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(deleted.rows_affected(), 0);
    sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
    let err = sqlx::query(
        "INSERT INTO external_credentials (tenant_id, provider, label, ciphertext, nonce, key_id, last4, validated_at, created_by, updated_by) \
         VALUES ($1, 'openrouter', 'x', $2, $3, 'v1', 'abcd', now(), $4, $4)",
    )
    .bind(acme.id())
    .bind(vec![7u8; 30])
    .bind(vec![1u8; 12])
    .bind(actor)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    sqlx::query("ROLLBACK TO SAVEPOINT s")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM external_credentials")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
    drop(tx);

    // The ciphertext opens for acme only, and only with the master key that sealed it.
    let sealed = Sealed {
        ciphertext,
        nonce,
        key_id,
    };
    assert_eq!(
        k.open(acme.id(), "openrouter", "api_key", &sealed)
            .unwrap()
            .expose(),
        FAKE_KEY
    );
    assert_eq!(
        k.open(globex.id(), "openrouter", "api_key", &sealed)
            .unwrap_err(),
        SecretsError::Open,
        "moved to another tenant"
    );
    assert_eq!(
        k.open(acme.id(), "meta_cloud", "access_token", &sealed)
            .unwrap_err(),
        SecretsError::Open,
        "moved to a channel credential"
    );
    assert_eq!(
        keys(KEY_B)
            .open(acme.id(), "openrouter", "api_key", &sealed)
            .unwrap_err(),
        SecretsError::Open,
        "another master key"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn replacing_and_removing_the_key_are_audited_with_the_last_four_characters_only() {
    let (store, acme, _) = stores().await;
    let actor = a_user(&store, &acme).await;
    let k = keys(KEY_A);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(openrouter_statuses(&mut tx).await.is_empty());
    assert!(
        tx.load_external_credential(&k, "openrouter")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !tx.delete_external_credential("openrouter", actor)
            .await
            .unwrap(),
        "nothing to remove"
    );
    tx.put_external_credential(&k, "openrouter", "Clave", FAKE_KEY, actor)
        .await
        .unwrap();
    let second = "sk-or-v1-FAKE-second-key-for-rls-tests-4321";
    let status = tx
        .put_external_credential(&k, "openrouter", "Clave nueva", second, actor)
        .await
        .unwrap();
    assert_eq!(status.last4, "4321");
    let rows: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(rows, 1, "one key per tenant: replaced, not added");
    assert_eq!(
        tx.load_external_credential(&k, "openrouter")
            .await
            .unwrap()
            .unwrap()
            .expose(),
        second
    );
    assert!(
        tx.delete_external_credential("openrouter", actor)
            .await
            .unwrap()
    );
    assert!(openrouter_statuses(&mut tx).await.is_empty());
    let rows: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(rows, 0, "removing deletes the ciphertext");

    let audit: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT action, target_key, before::text, after::text FROM setup_audit_trail \
         WHERE section = 'external_credentials' AND target_type = 'external_credential' \
           AND target_key = 'openrouter' ORDER BY created_at, id",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    let actions: Vec<&str> = audit.iter().map(|a| a.0.as_str()).collect();
    assert_eq!(actions, ["create", "update", "delete"]);
    assert!(audit.iter().all(|a| a.1 == "openrouter"));
    assert_eq!(
        audit[1].2.as_deref(),
        Some(r#"{"label": "Clave", "last4": "WXYZ"}"#)
    );
    assert_eq!(
        audit[1].3.as_deref(),
        Some(r#"{"label": "Clave nueva", "last4": "4321"}"#)
    );
    assert_eq!(audit[2].3, None);
    let dump = format!("{audit:?}");
    assert!(
        !dump.contains("FAKE"),
        "the key never reaches the audit: {dump}"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_move_a_credential_to_another_tenant_or_provider() {
    let (store, acme, globex) = stores().await;
    let actor = a_user(&store, &acme).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.put_external_credential(&keys(KEY_A), "openrouter", "Clave", FAKE_KEY, actor)
        .await
        .unwrap();
    for (column, value) in [
        ("tenant_id", globex.id().to_string()),
        ("provider", "twilio".to_string()),
    ] {
        sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
        let sql = format!(
            "UPDATE external_credentials SET {column} = {} WHERE provider = 'openrouter'",
            if column == "tenant_id" {
                "$1::uuid"
            } else {
                "$1"
            }
        );
        let err = sqlx::query(&sql)
            .bind(&value)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{column}: {err}");
        assert!(
            err.to_string().contains("permission denied"),
            "{column}: {err}"
        );
        sqlx::query("ROLLBACK TO SAVEPOINT s")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    // The row is where it was.
    let (provider, owned): (String, bool) = sqlx::query_as(
        "SELECT provider, tenant_id = current_setting('app.tenant_id')::uuid \
         FROM external_credentials WHERE provider = 'openrouter'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!((provider.as_str(), owned), ("openrouter", true));
}

async fn openrouter_statuses(
    tx: &mut vantegrate_core_store::TenantTx,
) -> Vec<vantegrate_core_store::external_credentials::ExternalCredentialStatus> {
    tx.external_credential_statuses()
        .await
        .unwrap()
        .into_iter()
        .filter(|s| s.provider == "openrouter")
        .collect()
}
