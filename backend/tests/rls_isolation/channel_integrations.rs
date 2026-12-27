//! Channel integrations (T69, migration 0027): `channel_lines` and `channel_credentials` force RLS
//! with the policy pair and minimal grants, a tenant never sees or writes another tenant's rows,
//! a provider line belongs to exactly one tenant, `resolve_channel_line` returns the owner of an
//! active line and nothing else, and the store seals/opens credentials against real Postgres.
//! Raw-SQL writes run in transactions that roll back; store writes commit rows with unique
//! (random) provider line ids, so the shared tenants keep working.

use super::*;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::channel_integrations::{
    CreateLine, CredentialsError, LineChanges, NewChannelLine, PROVIDER_META_CLOUD,
};
use vantegrate_core_store::secrets::{SecretKeys, SecretsError};

// Obviously fake master keys (base64 of 32 bytes), never real ones.
const KEY_A: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const KEY_B: &str = "H/4d/Bv6Gfgd9hX0E/IQDw4NDAsKCQgHBgUEAwIBAAA=";

fn keys(key: &'static str, id: &'static str) -> SecretKeys {
    SecretKeys::from_lookup(|k| match k {
        "CHANNEL_SECRETS_KEY" => Some(key.to_string()),
        "CHANNEL_SECRETS_KEY_ID" => Some(id.to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap()
}

fn line_id() -> String {
    format!("9{}", Uuid::now_v7().as_u128() % 10u128.pow(14))
}

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 4).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    (store, acme, globex)
}

async fn make_line(store: &Store, tenant: &TenantContext, external: &str, actor: Uuid) -> Uuid {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    let new = NewChannelLine {
        channel: "Whatsapp",
        external_line_id: external,
        display_name: "FAKE line",
        account_id: None,
        access_token_credential: None,
        app_secret_credential: None,
    };
    let CreateLine::Created(line) = tx.create_channel_line(&new, actor).await.unwrap() else {
        panic!("{external} should be free");
    };
    tx.commit().await.unwrap();
    line.id
}

/// An existing user of the tenant (audit rows reference it).
async fn a_user(pool: &PgPool, tenant: Uuid) -> Uuid {
    let mut tx = tx_as(pool, tenant).await;
    sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn both_tables_force_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    for table in ["channel_lines", "channel_credentials"] {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}"
        );
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            policies,
            [
                ("allow_all".to_string(), "PERMISSIVE".to_string()),
                ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
            ],
            "{table}"
        );
        for (privilege, expected) in [
            ("SELECT", true),
            ("INSERT", table != "channel_credentials"),
            ("UPDATE", false),
            ("DELETE", false),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table} table {privilege}");
        }
    }
    for (table, column, expected) in [
        ("channel_lines", "display_name", true),
        ("channel_lines", "is_active", true),
        ("channel_lines", "updated_at", true),
        ("channel_lines", "account_id", true),
        ("channel_lines", "access_token_credential", true),
        ("channel_lines", "app_secret_credential", true),
        ("channel_lines", "tenant_id", false),
        ("channel_lines", "channel", false),
        ("channel_lines", "provider", false),
        ("channel_lines", "external_line_id", false),
        ("channel_credentials", "ciphertext", false),
        ("channel_credentials", "nonce", false),
        ("channel_credentials", "key_id", false),
        ("channel_credentials", "fingerprint", false),
        ("channel_credentials", "tenant_id", false),
        ("channel_credentials", "kind", false),
        ("channel_credentials", "provider", false),
    ] {
        let has: bool =
            sqlx::query_scalar("SELECT has_column_privilege(current_user, $1, $2, 'UPDATE')")
                .bind(format!("public.{table}"))
                .bind(column)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{table}.{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_cannot_see_or_write_another_tenants_lines() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let ext = line_id();
    let mut tx = tx_as(&pool, a).await;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, 'FAKE') RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .bind(&ext)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_lines WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's line");
    let updated = sqlx::query("UPDATE channel_lines SET is_active = false WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(updated.rows_affected(), 0, "globex cannot update it");
    // Globex may not write a row that names acme either.
    sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
    let err = sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, 'FAKE')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .bind(line_id())
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    sqlx::query("ROLLBACK TO SAVEPOINT s")
        .execute(&mut *tx)
        .await
        .unwrap();
    // Without any tenant context there are no rows at all.
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_lines")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no lines");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_line_references_only_credentials_of_its_own_tenant_and_keeps_them() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let actor = a_user(&pool, g).await;
    let key = format!("wa_{}", Uuid::now_v7().simple());
    let mut tx = tx_as(&pool, g).await;
    sqlx::query(
        "INSERT INTO external_credentials (tenant_id, provider, label, ciphertext, nonce, key_id, \
            last4, created_by, updated_by) VALUES ($1, $2, 'FAKE', $3, $4, 'v1', 'FAKE', $5, $5)",
    )
    .bind(g)
    .bind(&key)
    .bind(vec![1u8; 20])
    .bind(vec![2u8; 12])
    .bind(actor)
    .execute(&mut *tx)
    .await
    .unwrap();
    let insert = "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, \
        display_name, account_id, access_token_credential, app_secret_credential) \
        VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, 'FAKE', $4, $5, $6)";
    let run = |tenant: Uuid, account: &str, token: Option<String>, secret: Option<String>| {
        sqlx::query(insert)
            .bind(Uuid::now_v7())
            .bind(tenant)
            .bind(line_id())
            .bind(account.to_string())
            .bind(token)
            .bind(secret)
    };
    run(g, "123", Some(key.clone()), Some(key.clone()))
        .execute(&mut *tx)
        .await
        .unwrap();
    for (what, query, expected) in [
        ("account id", run(g, "12a", None, None), "23514"),
        (
            "unknown key",
            run(g, "1", Some("nope".into()), None),
            "23503",
        ),
        (
            "unknown key",
            run(g, "1", None, Some("nope".into())),
            "23503",
        ),
    ] {
        sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
        let err = query.execute(&mut *tx).await.unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some(expected), "{what}: {err}");
        sqlx::query("ROLLBACK TO SAVEPOINT s")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    // A referenced credential cannot be deleted.
    sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
    let err = sqlx::query("DELETE FROM external_credentials WHERE provider = $1")
        .bind(&key)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    sqlx::query("ROLLBACK TO SAVEPOINT s")
        .execute(&mut *tx)
        .await
        .unwrap();
    // Another tenant cannot name it.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(a.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    for (token, secret) in [(Some(key.clone()), None), (None, Some(key.clone()))] {
        sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
        let err = run(a, "1", token, secret)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
        sqlx::query("ROLLBACK TO SAVEPOINT s")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_provider_line_belongs_to_one_tenant_and_values_are_checked() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let ext = line_id();
    let insert = "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
                  VALUES ($1, $2, $3, $4, $5, $6)";
    let mut tx = tx_as(&pool, a).await;
    sqlx::query(insert)
        .bind(Uuid::now_v7())
        .bind(a)
        .bind("Whatsapp")
        .bind("meta_cloud")
        .bind(&ext)
        .bind("FAKE")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
    // Same tenant, same channel and line: the tenant-level UNIQUE.
    let err = sqlx::query(insert)
        .bind(Uuid::now_v7())
        .bind(a)
        .bind("Whatsapp")
        .bind("meta_cloud")
        .bind(&ext)
        .bind("FAKE")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
    sqlx::query("ROLLBACK TO SAVEPOINT s")
        .execute(&mut *tx)
        .await
        .unwrap();
    // Another tenant, same provider line: refused by the global UNIQUE.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = sqlx::query(insert)
        .bind(Uuid::now_v7())
        .bind(g)
        .bind("Whatsapp")
        .bind("meta_cloud")
        .bind(&ext)
        .bind("FAKE")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
    assert!(
        format!("{err}").contains("channel_lines_provider_line_key"),
        "the global constraint refused it: {err}"
    );
    drop(tx);

    for (channel, provider, external, name) in [
        ("Telegram", "meta_cloud", "1234", "FAKE"),
        ("Whatsapp", "twilio", "1234", "FAKE"),
        ("Whatsapp", "meta_cloud", "", "FAKE"),
        ("Whatsapp", "meta_cloud", "1234", "   "),
    ] {
        let mut tx = tx_as(&pool, a).await;
        let err = sqlx::query(insert)
            .bind(Uuid::now_v7())
            .bind(a)
            .bind(channel)
            .bind(provider)
            .bind(external)
            .bind(name)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23514"),
            "{channel}/{provider}/{external:?}/{name:?}: {err}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_retired_credentials_table_is_read_only_for_the_app_and_isolated() {
    // Migration 0081: the Meta credentials live in `external_credentials`; the old table keeps its
    // sealed rows (reversible move) but the app role can no longer write or delete them.
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    for sql in [
        "INSERT INTO channel_credentials (tenant_id, provider, kind, ciphertext, nonce, key_id, fingerprint) \
         VALUES (current_setting('app.tenant_id')::uuid, 'meta_cloud', 'app_secret', \
                 '\\x0102030405060708090a0b0c0d0e0f1011'::bytea, '\\x000102030405060708090a0b'::bytea, 'v1', 'abcd')",
        "UPDATE channel_credentials SET fingerprint = 'zzzz'",
        "DELETE FROM channel_credentials WHERE kind = 'app_secret'",
    ] {
        sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
        let err = sqlx::query(sql).execute(&mut *tx).await.unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
        sqlx::query("ROLLBACK TO SAVEPOINT s")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_credentials")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no credentials");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn resolve_returns_only_the_owner_of_an_active_line() {
    let (store, acme, globex) = stores().await;
    let pool = pool(1).await;
    let actor = a_user(&pool, acme.id()).await;
    let ext = line_id();
    let id = make_line(&store, &acme, &ext, actor).await;

    // The webhook path: no tenant context, only the provider line.
    let found = store
        .resolve_channel_line(PROVIDER_META_CLOUD, &ext)
        .await
        .unwrap()
        .expect("resolved");
    assert_eq!((found.tenant_id, found.line_id), (acme.id(), id));
    assert!(
        store
            .resolve_channel_line(PROVIDER_META_CLOUD, &line_id())
            .await
            .unwrap()
            .is_none(),
        "unknown line"
    );
    assert!(
        store
            .resolve_channel_line("other_provider", &ext)
            .await
            .unwrap()
            .is_none(),
        "same line id under another provider"
    );
    let long_prefix = format!("{}%", &ext[..6]);
    for pattern in ["%", &ext[..4], long_prefix.as_str()] {
        assert!(
            store
                .resolve_channel_line(PROVIDER_META_CLOUD, pattern)
                .await
                .unwrap()
                .is_none(),
            "exact match only: {pattern}"
        );
    }

    // The function is not a general read path: the table itself stays invisible without context,
    // and the function exposes exactly two columns.
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_lines")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(visible, 0, "a plain app connection sees no lines");
    let cols: Vec<String> = sqlx::query_scalar(
        "SELECT unnest(proargnames) FROM pg_proc WHERE oid = 'resolve_channel_line(text, text)'::regprocedure",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        cols,
        ["p_provider", "p_external_line_id", "tenant_id", "line_id"]
    );

    // Another tenant cannot claim the same provider line, and the owner stays the owner.
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    let dup = NewChannelLine {
        channel: "Whatsapp",
        external_line_id: &ext,
        display_name: "FAKE thief",
        account_id: None,
        access_token_credential: None,
        app_secret_credential: None,
    };
    assert!(matches!(
        tx.create_channel_line(&dup, actor).await.unwrap(),
        CreateLine::Duplicate
    ));
    drop(tx);
    let again = store
        .resolve_channel_line(PROVIDER_META_CLOUD, &ext)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(again.tenant_id, acme.id());

    // A disabled line stops resolving; enabling it brings it back.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let off = LineChanges {
        is_active: Some(false),
        ..Default::default()
    };
    tx.update_channel_line(id, &off, actor).await.unwrap();
    tx.commit().await.unwrap();
    assert!(
        store
            .resolve_channel_line(PROVIDER_META_CLOUD, &ext)
            .await
            .unwrap()
            .is_none(),
        "disabled line"
    );
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let on = LineChanges {
        is_active: Some(true),
        ..Default::default()
    };
    tx.update_channel_line(id, &on, actor).await.unwrap();
    tx.commit().await.unwrap();
    assert!(
        store
            .resolve_channel_line(PROVIDER_META_CLOUD, &ext)
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_resolve_function_is_definer_with_a_fixed_search_path_and_no_public_execute() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig, \
                has_function_privilege(current_user, p.oid, 'EXECUTE') AS app_can, \
                EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_can \
         FROM pg_proc p WHERE p.oid = 'resolve_channel_line(text, text)'::regprocedure",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("prosecdef"));
    assert_eq!(row.get::<String, _>("owner"), "vantegrate_migrator");
    let config: Vec<String> = row.get("proconfig");
    assert_eq!(config, ["search_path=pg_catalog, pg_temp"]);
    assert!(row.get::<bool, _>("app_can"));
    assert!(!row.get::<bool, _>("public_can"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn credentials_roundtrip_through_postgres_and_stay_bound_to_tenant_and_key() {
    let (store, acme, globex) = stores().await;
    let pool = pool(1).await;
    let actor = a_user(&pool, acme.id()).await;
    let a = keys(KEY_A, "v1");
    let marker = format!("{:x}", Uuid::now_v7().as_u128() & 0xffff_ffff);
    let (token, app_secret) = (
        format!("FAKE-access-token-{marker}"),
        format!("FAKE-app-secret-{marker}"),
    );

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for (kind, value) in [("access_token", &token), ("app_secret", &app_secret)] {
        let status = tx
            .put_channel_credential(&a, PROVIDER_META_CLOUD, kind, value, actor)
            .await
            .unwrap();
        assert_eq!(status.fingerprint, value[value.len() - 4..]);
    }
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let loaded = tx
        .load_channel_credentials(&a, PROVIDER_META_CLOUD)
        .await
        .unwrap();
    assert_eq!(loaded.access_token.unwrap().expose(), token);
    assert_eq!(loaded.app_secret.unwrap().expose(), app_secret);
    // The stored bytes are not the plaintext.
    let raw: Vec<u8> = sqlx::query_scalar(
        "SELECT ciphertext FROM external_credentials WHERE provider = 'meta_cloud_access_token'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(!raw.windows(token.len()).any(|w| w == token.as_bytes()));
    drop(tx);

    // Another tenant does not get acme's values.
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    let theirs = tx
        .load_channel_credentials(&a, PROVIDER_META_CLOUD)
        .await
        .unwrap();
    assert_ne!(
        theirs.access_token.map(|s| s.expose().to_string()),
        Some(token.clone())
    );
    drop(tx);

    // A different master key cannot open them (error, not a silent None)...
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let wrong = tx
        .load_channel_credentials(&keys(KEY_B, "v1"), PROVIDER_META_CLOUD)
        .await
        .unwrap_err();
    assert!(matches!(
        wrong,
        CredentialsError::Secrets(SecretsError::Open)
    ));
    // ...nor can the same key under an id the row was not sealed with.
    let renamed = tx
        .load_channel_credentials(&keys(KEY_A, "v2"), PROVIDER_META_CLOUD)
        .await
        .unwrap_err();
    assert!(matches!(
        renamed,
        CredentialsError::Secrets(SecretsError::Open)
    ));
    drop(tx);

    // Copying acme's sealed access token into globex's row (what a DB-level attacker could do)
    // does not decrypt: the associated data names the tenant.
    let sealed: (Vec<u8>, Vec<u8>) = {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        sqlx::query_as(
            "SELECT ciphertext, nonce FROM external_credentials \
             WHERE provider = 'meta_cloud_access_token'",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap()
    };
    let globex_actor = a_user(&pool, globex.id()).await;
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    sqlx::query(
        "INSERT INTO external_credentials \
           (tenant_id, provider, label, ciphertext, nonce, key_id, last4, created_by, updated_by) \
         VALUES ($1, 'meta_cloud_access_token', 'FAKE', $2, $3, 'v1', 'abcd', $4, $4) \
         ON CONFLICT (tenant_id, provider) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, \
           nonce = EXCLUDED.nonce, key_id = 'v1'",
    )
    .bind(globex.id())
    .bind(&sealed.0)
    .bind(&sealed.1)
    .bind(globex_actor)
    .execute(&mut *tx)
    .await
    .unwrap();
    let moved = tx
        .load_channel_credentials(&a, PROVIDER_META_CLOUD)
        .await
        .unwrap_err();
    assert!(matches!(
        moved,
        CredentialsError::Secrets(SecretsError::Open)
    ));
    // The transaction is dropped: globex's real row is untouched.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn the_migrator_exemption_covers_lines_only_never_credentials() {
    // The resolve function needs the migrator to read `channel_lines` across tenants; the same
    // exemption on `channel_credentials` would let any migrator session read every tenant's
    // ciphertext. Seed a credential through the app role, then look as the migrator.
    // Sealed with the store and a real (fake-key) cipher, so other tests that open every
    // credential of the tenant keep working with this row present.
    let app = pool(1).await;
    let acme = tenant_id(&app, "acme").await;
    let actor = a_user(&app, acme).await;
    let (store, acme_ctx, _) = stores().await;
    let a = keys(KEY_A, "v1");
    let mut tx = store.begin_tenant(&acme_ctx).await.unwrap();
    tx.put_channel_credential(
        &a,
        PROVIDER_META_CLOUD,
        "verify_token",
        "FAKE-verify-token-0001",
        actor,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let mut tx = tx_as(&app, acme).await;
    let visible: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials WHERE provider LIKE 'meta\\_cloud\\_%'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    drop(tx);
    assert!(visible >= 1, "the tenant sees its own credentials");

    let migrator = migrator_pool(1).await;
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials WHERE provider LIKE 'meta\\_cloud\\_%'",
    )
    .fetch_one(&migrator)
    .await
    .unwrap();
    assert_eq!(
        seen, 0,
        "a migrator session without a tenant reads no credentials"
    );
    let err = sqlx::query(
        "INSERT INTO external_credentials \
           (tenant_id, provider, label, ciphertext, nonce, key_id, last4, created_by, updated_by) \
         VALUES ($1, 'meta_cloud_app_secret', 'FAKE', $2, $3, 'v1', 'fake', $4, $4)",
    )
    .bind(acme)
    .bind(vec![7u8; 30])
    .bind(vec![1u8; 12])
    .bind(actor)
    .execute(&migrator)
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "migrator writes are refused: {err}"
    );
    // Lines, by contrast, are readable by the migrator (that is what resolve_channel_line uses).
    let lines: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_lines")
        .fetch_one(&migrator)
        .await
        .unwrap();
    assert!(lines >= 0);
}

// ── Migration 0081: Meta credentials move to `external_credentials` ─────────────────────────────

fn move_sql() -> &'static str {
    include_str!("../../migrations/0081_channel_credentials_to_external.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0081")
}

async fn legacy_row(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    kind: &str,
    value: &str,
) -> Vec<u8> {
    let sealed = keys(KEY_A, "v1")
        .seal(tenant, PROVIDER_META_CLOUD, kind, value)
        .unwrap();
    sqlx::query(
        "INSERT INTO channel_credentials (tenant_id, provider, kind, ciphertext, nonce, key_id, fingerprint) \
         VALUES ($1, 'meta_cloud', $2, $3, $4, 'v1', $5) \
         ON CONFLICT (tenant_id, provider, kind) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, \
           nonce = EXCLUDED.nonce, fingerprint = EXCLUDED.fingerprint",
    )
    .bind(tenant)
    .bind(kind)
    .bind(&sealed.ciphertext)
    .bind(&sealed.nonce)
    .bind(&value[value.len() - 4..])
    .execute(&mut **tx)
    .await
    .unwrap();
    sealed.ciphertext
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migration_0081_moves_stored_values_per_tenant_verbatim() {
    let migrator = migrator_pool(1).await;
    let marker = format!("{:x}", Uuid::now_v7().as_u128() & 0xffff_ffff);
    let (a_val, g_val) = (
        format!("FAKE-acme-app-secret-{marker}"),
        format!("FAKE-globex-app-secret-{marker}"),
    );
    // Two tenants of its own inside the transaction: other tests commit credentials of the seeded
    // ones while this runs.
    let mut tx = migrator.begin().await.unwrap();
    let (acme, globex) = (Uuid::now_v7(), Uuid::now_v7());
    let mut ciphertexts = Vec::new();
    let mut actors = Vec::new();
    for (tenant, value) in [(acme, &a_val), (globex, &g_val)] {
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Moved')")
            .bind(tenant)
            .bind(format!("m{}", &tenant.simple().to_string()[20..]))
            .execute(&mut *tx)
            .await
            .unwrap();
        super::vantios_grants::enter_tenant(&mut tx, tenant).await;
        let actor = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
             VALUES ($1, $2, $3, 'x', 'Mover', true)",
        )
        .bind(actor)
        .bind(tenant)
        .bind(format!("mover-{}@example.test", actor.simple()))
        .execute(&mut *tx)
        .await
        .unwrap();
        ciphertexts.push(legacy_row(&mut tx, tenant, "app_secret", value).await);
        actors.push(actor);
    }

    for round in 0..2 {
        sqlx::raw_sql(move_sql()).execute(&mut *tx).await.unwrap();
        let a = keys(KEY_A, "v1");
        for (idx, (tenant, value)) in [(acme, &a_val), (globex, &g_val)].into_iter().enumerate() {
            super::vantios_grants::enter_tenant(&mut tx, tenant).await;
            let row: (Vec<u8>, Vec<u8>, String, String, String, String, Uuid) = sqlx::query_as(
                "SELECT ciphertext, nonce, last4, seal_provider, seal_kind, auth_type, created_by \
                 FROM external_credentials WHERE provider = 'meta_cloud_app_secret'",
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert_eq!(
                row.0, ciphertexts[idx],
                "round {round}: the bytes are copied verbatim"
            );
            assert_eq!(row.2, value[value.len() - 4..]);
            assert_eq!(
                (row.3.as_str(), row.4.as_str(), row.5.as_str()),
                ("meta_cloud", "app_secret", "bearer")
            );
            assert_eq!(row.6, actors[idx], "a user of the same tenant");
            // It opens with the context it was sealed under, and only for its own tenant.
            let sealed = vantegrate_core_store::secrets::Sealed {
                ciphertext: row.0.clone(),
                nonce: row.1.clone(),
                key_id: "v1".into(),
            };
            assert_eq!(
                a.open(tenant, &row.3, &row.4, &sealed).unwrap().expose(),
                value
            );
            let other = if tenant == acme { globex } else { acme };
            assert!(a.open(other, &row.3, &row.4, &sealed).is_err());
            let foreign: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM external_credentials WHERE tenant_id = $1",
            )
            .bind(other)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert_eq!(
                foreign, 0,
                "round {round}: RLS hides the other tenant's rows"
            );
        }
        super::vantios_grants::enter_tenant(&mut tx, acme).await;
        let rows: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM external_credentials WHERE provider LIKE 'meta\\_cloud\\_%'",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(rows, 1, "round {round}: idempotent");
    }
    // The old rows stay (reversible path): nothing was deleted or changed.
    let legacy: i64 = sqlx::query_scalar("SELECT count(*) FROM channel_credentials")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(legacy, 1);
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_moved_value_opens_with_its_legacy_context_and_a_new_write_reseals_it() {
    let (store, acme, _) = stores().await;
    let pool = pool(1).await;
    let actor = a_user(&pool, acme.id()).await;
    let a = keys(KEY_A, "v1");
    let value = format!(
        "FAKE-moved-token-{:x}",
        Uuid::now_v7().as_u128() & 0xffff_ffff
    );
    let legacy = a
        .seal(acme.id(), PROVIDER_META_CLOUD, "access_token", &value)
        .unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    sqlx::query(
        "INSERT INTO external_credentials \
           (tenant_id, provider, label, ciphertext, nonce, key_id, last4, created_by, updated_by, \
            seal_provider, seal_kind) \
         VALUES ($1, 'meta_cloud_access_token', 'FAKE', $2, $3, 'v1', $4, $5, $5, 'meta_cloud', 'access_token') \
         ON CONFLICT (tenant_id, provider) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, \
           nonce = EXCLUDED.nonce, last4 = EXCLUDED.last4, \
           seal_provider = 'meta_cloud', seal_kind = 'access_token'",
    )
    .bind(acme.id())
    .bind(&legacy.ciphertext)
    .bind(&legacy.nonce)
    .bind(&value[value.len() - 4..])
    .bind(actor)
    .execute(&mut *tx)
    .await
    .unwrap();
    let loaded = tx
        .load_channel_credentials(&a, PROVIDER_META_CLOUD)
        .await
        .unwrap();
    assert_eq!(loaded.access_token.unwrap().expose(), value);

    let next = format!(
        "FAKE-new-token-{:x}",
        Uuid::now_v7().as_u128() & 0xffff_ffff
    );
    tx.put_channel_credential(&a, PROVIDER_META_CLOUD, "access_token", &next, actor)
        .await
        .unwrap();
    let seal: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT seal_provider, seal_kind FROM external_credentials WHERE provider = 'meta_cloud_access_token'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        seal,
        (None, None),
        "a new write seals with the usual context"
    );
    let loaded = tx
        .load_channel_credentials(&a, PROVIDER_META_CLOUD)
        .await
        .unwrap();
    assert_eq!(loaded.access_token.unwrap().expose(), next);
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migration_0081_aborts_instead_of_skipping_a_tenant_whose_credential_has_no_user_to_own_it()
{
    let migrator = migrator_pool(1).await;
    let mut tx = migrator.begin().await.unwrap();
    let orphan = Uuid::now_v7();
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'No users')")
        .bind(orphan)
        .bind(format!("t{}", &orphan.simple().to_string()[20..]))
        .execute(&mut *tx)
        .await
        .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, orphan).await;
    legacy_row(&mut tx, orphan, "app_secret", "FAKE-orphan-app-secret-0001").await;

    let err = sqlx::raw_sql(move_sql())
        .execute(&mut *tx)
        .await
        .unwrap_err();
    let text = err.to_string();
    assert!(
        text.contains(&orphan.to_string()) && text.contains("no user"),
        "the migration names the tenant and the reason: {text}"
    );
    assert!(
        !text.contains("FAKE-orphan"),
        "the error never carries a secret"
    );
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migration_0081_aborts_when_another_credential_already_uses_the_key() {
    let migrator = migrator_pool(1).await;
    let mut tx = migrator.begin().await.unwrap();
    let (tenant, actor) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Taken key')")
        .bind(tenant)
        .bind(format!("k{}", &tenant.simple().to_string()[20..]))
        .execute(&mut *tx)
        .await
        .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, tenant).await;
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
         VALUES ($1, $2, $3, 'x', 'Owner', true)",
    )
    .bind(actor)
    .bind(tenant)
    .bind(format!("owner-{}@example.test", actor.simple()))
    .execute(&mut *tx)
    .await
    .unwrap();
    legacy_row(
        &mut tx,
        tenant,
        "verify_token",
        "FAKE-old-verify-token-0001",
    )
    .await;
    sqlx::query(
        "INSERT INTO external_credentials \
           (tenant_id, provider, label, ciphertext, nonce, key_id, last4, created_by, updated_by) \
         VALUES ($1, 'meta_cloud_verify_token', 'FAKE', $2, $3, 'v1', 'abcd', $4, $4)",
    )
    .bind(tenant)
    .bind(vec![9u8; 30])
    .bind(vec![3u8; 12])
    .bind(actor)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("SAVEPOINT before_move")
        .execute(&mut *tx)
        .await
        .unwrap();

    let text = sqlx::raw_sql(move_sql())
        .execute(&mut *tx)
        .await
        .expect_err("the channel value must not be dropped silently")
        .to_string();
    assert!(
        text.contains(&tenant.to_string()) && text.contains("meta_cloud/verify_token"),
        "the migration names the tenant and the credential: {text}"
    );
    assert!(
        !text.contains("FAKE-old"),
        "the error never carries a secret"
    );

    sqlx::query("ROLLBACK TO SAVEPOINT before_move")
        .execute(&mut *tx)
        .await
        .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, tenant).await;
    let kept: Vec<u8> = sqlx::query_scalar(
        "SELECT ciphertext FROM external_credentials WHERE provider = 'meta_cloud_verify_token'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(kept, vec![9u8; 30], "the existing credential is untouched");
    // Rolled back on drop.
}

// ── Migration 0111: the channels grant and the line of a message ───────────────────────────────

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migration_0111_keeps_the_channels_of_who_has_setup_manage_and_no_one_else() {
    let backfill = include_str!("../../migrations/0111_sellium_channels_grant.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0111");
    let migrator = migrator_pool(1).await;
    let mut tx = migrator.begin().await.unwrap();
    let tenant = Uuid::now_v7();
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Channels')")
        .bind(tenant)
        .bind(format!("c{}", &tenant.simple().to_string()[20..]))
        .execute(&mut *tx)
        .await
        .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, tenant).await;
    for (key, kind, resource, mask) in [
        ("manager", "setup", "setup", 512),
        ("keeper", "tool", "external-credentials", 1024),
    ] {
        let set = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, $3)",
        )
        .bind(set)
        .bind(tenant)
        .bind(key)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
             resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(set)
        .bind(kind)
        .bind(resource)
        .bind(mask)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for round in 0..2 {
        sqlx::raw_sql(backfill).execute(&mut *tx).await.unwrap();
        super::vantios_grants::enter_tenant(&mut tx, tenant).await;
        let holders: Vec<String> = sqlx::query_scalar(
            "SELECT s.key FROM permission_sets s JOIN permission_set_grants g \
               ON g.permission_set_id = s.id AND g.tenant_id = s.tenant_id \
             WHERE s.tenant_id = $1 AND g.resource_type = 'tool' \
               AND g.resource_key = 'sellium-channels' AND g.actions_mask = 1024",
        )
        .bind(tenant)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert_eq!(holders, ["manager"], "round {round}");
    }
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn a_message_cannot_name_the_line_of_another_company() {
    let pool = migrator_pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = pool.begin().await.unwrap();
    super::vantios_grants::enter_tenant(&mut tx, globex).await;
    let foreign = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, 'FAKE')",
    )
    .bind(foreign)
    .bind(globex)
    .bind(line_id())
    .execute(&mut *tx)
    .await
    .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, acme).await;
    let chat = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key) \
         VALUES ($1, $2, 'Whatsapp', $3)",
    )
    .bind(chat)
    .bind(acme)
    .bind(line_id())
    .execute(&mut *tx)
    .await
    .unwrap();
    let err = sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, sent_date, \
            source, channel_line_id) VALUES ($1, $2, $3, 'x', true, now(), 'channel', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(chat)
    .bind(foreign)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
}
