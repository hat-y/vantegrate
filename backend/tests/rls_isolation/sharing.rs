//! The sharing tables (T9d, migration 0013): forced RLS with the policy pair, exact grants of the
//! app role, tenant isolation, composite foreign keys and the shape CHECKs.

use super::*;

const TABLES: [&str; 2] = ["record_shares", "sharing_rules"];

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_sharing_tables_force_rls_with_the_policy_pair() {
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
        assert!(not_null, "{table}");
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
async fn the_app_role_has_exactly_the_sharing_grants() {
    let pool = pool(1).await;
    let privilege = |table: &'static str, kind: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, bool>("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(kind)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    for table in TABLES {
        for (kind, expected) in [
            ("SELECT", true),
            ("INSERT", true),
            ("DELETE", true),
            ("UPDATE", false),
            ("TRUNCATE", false),
        ] {
            assert_eq!(privilege(table, kind).await, expected, "{table} {kind}");
        }
    }
    // A share is never updated (a new level is revoke + share); a rule only its editable members.
    for (table, column, expected) in [
        ("record_shares", "access_level", false),
        ("record_shares", "user_id", false),
        ("sharing_rules", "name", true),
        ("sharing_rules", "criteria", true),
        ("sharing_rules", "target_type", true),
        ("sharing_rules", "target_user_id", true),
        ("sharing_rules", "target_role_id", true),
        ("sharing_rules", "access_level", true),
        ("sharing_rules", "active", true),
        ("sharing_rules", "updated_at", true),
        ("sharing_rules", "id", false),
        ("sharing_rules", "tenant_id", false),
        ("sharing_rules", "object_id", false),
        ("sharing_rules", "created_by", false),
        ("sharing_rules", "created_at", false),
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

async fn insert_share(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    record: Uuid,
    user: Uuid,
    level: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO record_shares (id, tenant_id, record_id, user_id, access_level) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(record)
    .bind(user)
    .bind(level)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn insert_rule(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    object: Uuid,
    criteria: &str,
    target: (&str, Option<Uuid>, Option<Uuid>),
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO sharing_rules (id, tenant_id, object_id, name, criteria, target_type, \
         target_user_id, target_role_id, access_level) \
         VALUES ($1, $2, $3, 'r', $4::text::jsonb, $5, $6, $7, 'read')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(object)
    .bind(criteria)
    .bind(target.0)
    .bind(target.1)
    .bind(target.2)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn first_role(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> Uuid {
    sqlx::query_scalar("SELECT id FROM roles ORDER BY id LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_sees_and_writes_only_its_own_shares_and_rules() {
    let pool = pool(12).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let object: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let role = first_role(&mut tx).await;
    let record = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id) \
         VALUES ($1, $2, $3, '{}'::jsonb, $4)",
    )
    .bind(record)
    .bind(a)
    .bind(object)
    .bind(user)
    .execute(&mut *tx)
    .await
    .unwrap();
    insert_share(&mut tx, a, record, user, "read")
        .await
        .unwrap();
    let crit = r#"[{"field":"Name","op":"eq","value":"x"}]"#;
    insert_rule(&mut tx, a, object, crit, ("role", None, Some(role)))
        .await
        .unwrap();
    insert_rule(&mut tx, a, object, crit, ("user", Some(user), None))
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // The other tenant sees none of it, cannot change it and cannot write with a foreign tenant id.
    let mut tx = tx_as(&pool, g).await;
    for table in TABLES {
        let seen: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(seen, 0, "{table}");
    }
    let gone = sqlx::query("DELETE FROM record_shares")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(gone.rows_affected(), 0);
    let touched = sqlx::query("UPDATE sharing_rules SET active = false")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(touched.rows_affected(), 0);
    let err = insert_share(&mut tx, a, record, user, "read")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "WITH CHECK refuses another tenant"
    );
    drop(tx);
    // No tenant context at all: nothing visible.
    for table in TABLES {
        let none: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(none, 0, "{table}");
    }

    // The rows of tenant A, from its own session: the unique pair, the level CHECK, the rule
    // shape CHECKs and the composite foreign keys (record, user, role, object of ITS tenant).
    let mut tx = tx_as(&pool, a).await;
    let err = insert_share(&mut tx, a, record, user, "read")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "one share per record and user"
    );
    let mut tx = tx_as(&pool, a).await;
    let err = insert_share(&mut tx, a, record, Uuid::now_v7(), "write")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23514"),
        "only read or edit"
    );
    let g_user: Uuid = {
        let mut gtx = tx_as(&pool, g).await;
        let id = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
            .fetch_one(&mut *gtx)
            .await
            .unwrap();
        gtx.commit().await.unwrap();
        id
    };
    let mut tx = tx_as(&pool, a).await;
    let err = insert_share(&mut tx, a, record, g_user, "read")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "a foreign user cannot be a target"
    );
    for (crit, target, code) in [
        ("[]", ("user", Some(user), None), "23514"),
        ("{}", ("user", Some(user), None), "23514"),
        (
            r#"[{"field":"Name"}]"#,
            ("group", Some(user), None),
            "23514",
        ),
        (crit, ("user", None, Some(role)), "23514"),
        (crit, ("role", Some(user), None), "23514"),
        (crit, ("role", None, None), "23514"),
        (crit, ("user", Some(g_user), None), "23503"),
        (crit, ("role", None, Some(Uuid::now_v7())), "23503"),
    ] {
        let mut tx = tx_as(&pool, a).await;
        let err = insert_rule(&mut tx, a, object, crit, target)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some(code), "{crit} {target:?}");
    }
    let mut tx = tx_as(&pool, a).await;
    let err = insert_rule(&mut tx, a, Uuid::now_v7(), crit, ("user", Some(user), None))
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "unknown object");
}
