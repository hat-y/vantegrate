//! Object/field definition tables and the definition audit (T10a, migration 0011): forced RLS with
//! the policy pair, exact grants of the app role, tenant isolation, composite foreign keys and the
//! CHECKs that mirror the TS rules.

use super::*;

const TABLES: [&str; 3] = [
    "object_definitions",
    "field_definitions",
    "custom_object_record_audit",
];

async fn insert_object(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    api_name: &str,
    resource: &str,
    system: bool,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO object_definitions (id, tenant_id, api_name, label, plural_label, is_system, permission_resource) \
         VALUES ($1, $2, $3, 'L', 'Ls', $4, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(api_name)
    .bind(system)
    .bind(resource)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

async fn insert_field(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    object: Uuid,
    api_name: &str,
    kind: &str,
    unique_indexed: (bool, bool),
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind, is_unique, is_indexed) \
         VALUES ($1, $2, $3, $4, 'L', $5, $6, $7)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(object)
    .bind(api_name)
    .bind(kind)
    .bind(unique_indexed.0)
    .bind(unique_indexed.1)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

fn suffix() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn definition_tables_force_rls_with_the_policy_pair_and_tenant_id() {
    let pool = pool(1).await;
    for table in TABLES {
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
        let not_null: bool = sqlx::query_scalar(
            "SELECT attnotnull FROM pg_attribute \
             WHERE attrelid = ('public.' || $1)::regclass AND attname = 'tenant_id'",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(not_null, "{table}.tenant_id NOT NULL");
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        let want = [
            ("allow_all", "PERMISSIVE"),
            ("tenant_isolation", "RESTRICTIVE"),
        ];
        assert_eq!(
            policies,
            want.map(|(a, b)| (a.to_string(), b.to_string())),
            "{table}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_has_only_the_minimum_grants_on_definition_tables() {
    let pool = pool(1).await;
    let table_grants = [
        ("object_definitions", [true, true, false, false]),
        ("field_definitions", [true, true, false, false]),
        // Append-only: no UPDATE, no DELETE.
        ("custom_object_record_audit", [true, true, false, false]),
    ];
    for (table, [select, insert, update, delete]) in table_grants {
        for (privilege, expected) in [
            ("SELECT", select),
            ("INSERT", insert),
            ("UPDATE", update),
            ("DELETE", delete),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table}: {privilege}");
        }
    }
    for (table, column, expected) in [
        ("object_definitions", "label", true),
        ("object_definitions", "plural_label", true),
        ("object_definitions", "description", true),
        ("object_definitions", "owd", true),
        ("object_definitions", "is_active", true),
        ("object_definitions", "version", true),
        ("object_definitions", "api_name", false),
        ("object_definitions", "is_system", false),
        ("object_definitions", "permission_resource", false),
        ("object_definitions", "tenant_id", false),
        ("field_definitions", "label", true),
        ("field_definitions", "config", true),
        ("field_definitions", "display_order", true),
        ("field_definitions", "is_active", true),
        ("field_definitions", "api_name", false),
        ("field_definitions", "kind", false),
        ("field_definitions", "required", false),
        ("field_definitions", "is_unique", false),
        ("field_definitions", "object_id", false),
        ("field_definitions", "tenant_id", false),
    ] {
        let has: bool =
            sqlx::query_scalar("SELECT has_column_privilege(current_user, $1, $2, 'UPDATE')")
                .bind(format!("public.{table}"))
                .bind(column)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{table}.{column}: UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_sees_only_its_own_definitions_and_none_without_context() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    for tenant in [a, g] {
        let mut tx = tx_as(&pool, tenant).await;
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT tenant_id, api_name FROM object_definitions")
                .fetch_all(&mut *tx)
                .await
                .unwrap();
        assert!(rows.iter().all(|r| r.0 == tenant), "only own rows");
        let names: Vec<&str> = rows.iter().map(|r| r.1.as_str()).collect();
        for core in ["Category", "Customer", "Product", "Order"] {
            assert!(
                names.contains(&core),
                "S27: {core} exists in every tenant: {names:?}"
            );
        }
        let fields: i64 =
            sqlx::query_scalar("SELECT count(*) FROM field_definitions WHERE tenant_id <> $1")
                .bind(tenant)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(fields, 0);
    }
    for table in TABLES {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table}: no tenant context, no rows");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_definition_cannot_be_written_for_another_tenant_or_point_at_one() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let name = format!("Rls{}__c", suffix());
    let mut tx = tx_as(&pool, a).await;
    let err = insert_object(
        &mut tx,
        g,
        &name,
        &name.to_lowercase()[..name.len() - 3],
        false,
    )
    .await
    .expect_err("object for another tenant");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    // A field whose object belongs to another tenant: RLS hides the object from the composite
    // foreign key check of the field's own tenant (23503), and a foreign tenant_id is 42501.
    let mut tx = tx_as(&pool, g).await;
    let theirs: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    let err = insert_field(&mut tx, a, theirs, "X", "text", (false, false))
        .await
        .expect_err("field pointing at another tenant's object");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    let mine: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let err = insert_field(&mut tx, g, mine, "X", "text", (false, false))
        .await
        .expect_err("field with a foreign tenant_id");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);
    // update/delete never touch the other tenant's rows (and delete is not even granted).
    let mut tx = tx_as(&pool, a).await;
    let touched =
        sqlx::query("UPDATE object_definitions SET label = 'hijack' WHERE tenant_id = $1")
            .bind(g)
            .execute(&mut *tx)
            .await
            .unwrap()
            .rows_affected();
    assert_eq!(touched, 0);
    let err = sqlx::query("DELETE FROM object_definitions")
        .execute(&mut *tx)
        .await
        .expect_err("no DELETE");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_checks_mirror_the_ts_definition_rules() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let s = suffix();
    let bad_objects: [(&str, &str, bool); 9] = [
        ("Plain", "plainx", false),        // custom needs __c
        ("__c", "x", false),               // no base name
        ("1abc__c", "x1abc", false),       // starts with a digit
        ("Has-Dash__c", "hasdash", false), // illegal character
        ("sys-x", "sysx", true),           // illegal character
        ("Tabby", "tab", true),            // reserved capability key
        ("Upper", "Upper", true),          // resource must be lowercase
        ("Setty", "setup", true),          // reserved capability key
        ("Empty", "", true),               // resource not empty
    ];
    for (api, resource, system) in bad_objects {
        let mut tx = tx_as(&pool, a).await;
        let err = insert_object(&mut tx, a, api, resource, system)
            .await
            .expect_err(api);
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{api}: {err}");
    }
    let mut tx = tx_as(&pool, a).await;
    let long = format!("{}__c", "x".repeat(78));
    let err = insert_object(&mut tx, a, &long, &format!("l{s}"), false)
        .await
        .expect_err("81 chars");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(tx);

    let mut tx = tx_as(&pool, a).await;
    insert_object(&mut tx, a, &format!("Chk{s}__c"), &format!("chk{s}"), false)
        .await
        .unwrap();
    let dup = insert_object(
        &mut tx,
        a,
        &format!("Chk{s}__c"),
        &format!("other{s}"),
        false,
    )
    .await;
    assert_eq!(
        sqlstate(&dup.expect_err("duplicate api name")).as_deref(),
        Some("23505")
    );
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    insert_object(&mut tx, a, &format!("Chk{s}__c"), &format!("chk{s}"), false)
        .await
        .unwrap();
    let clash = insert_object(&mut tx, a, &format!("Chz{s}__c"), &format!("chk{s}"), false).await;
    assert_eq!(
        sqlstate(&clash.expect_err("duplicate capability key")).as_deref(),
        Some("23505")
    );
    drop(tx);

    let mut tx = tx_as(&pool, a).await;
    let object = insert_object(&mut tx, a, &format!("Fld{s}__c"), &format!("fld{s}"), false)
        .await
        .unwrap();
    for (api, kind, ui, ok) in [
        ("Fine__c", "text", (false, false), true),
        ("Uniq__c", "text", (true, true), true),
        ("Ref__c", "lookup", (true, false), true), // a unique lookup needs no index
        ("NoIdx__c", "text", (true, false), false), // unique needs indexed
        ("Bad Name", "text", (false, false), false),
        ("9x", "text", (false, false), false),
        ("Kind__c", "formula", (false, false), false),
        ("Kind__c", "TEXT", (false, false), false),
        ("Long", "text", (false, false), true),
    ] {
        sqlx::query("SAVEPOINT p").execute(&mut *tx).await.unwrap();
        let res = insert_field(&mut tx, a, object, api, kind, ui).await;
        if ok {
            res.unwrap_or_else(|e| panic!("{api}: {e}"));
        } else {
            let err = res.expect_err(api);
            assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{api}: {err}");
            sqlx::query("ROLLBACK TO SAVEPOINT p")
                .execute(&mut *tx)
                .await
                .unwrap();
        }
    }
    let too_long = "f".repeat(41);
    let err = insert_field(&mut tx, a, object, &too_long, "text", (false, false))
        .await
        .expect_err("41");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(tx);

    // OWD only accepts the three values; the default is Private (S24).
    let mut tx = tx_as(&pool, a).await;
    let id = insert_object(&mut tx, a, &format!("Owd{s}__c"), &format!("owd{s}"), false)
        .await
        .unwrap();
    let owd: String = sqlx::query_scalar("SELECT owd FROM object_definitions WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(owd, "private");
    sqlx::query("UPDATE object_definitions SET owd = 'public_read_write' WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = sqlx::query("UPDATE object_definitions SET owd = 'open' WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .expect_err("owd");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
}
