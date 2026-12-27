//! The authorized sites of a web chat line (migration 0114) force RLS and belong to the company of
//! their line.

use sqlx::Row;
use uuid::Uuid;

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_sites_of_a_web_chat_force_rls_with_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.channel_line_sites'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'channel_line_sites' ORDER BY policyname",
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
            "SELECT has_table_privilege(current_user, 'public.channel_line_sites', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn a_company_neither_sees_nor_writes_the_sites_of_another() {
    let migrator = migrator_pool(1).await;
    let mut tx = migrator.begin().await.unwrap();
    let mut tenants = Vec::new();
    for slug in ["acme", "globex"] {
        let id: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
            .bind(slug)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tenants.push(id);
    }
    let (acme, globex) = (tenants[0], tenants[1]);
    super::vantios_grants::enter_tenant(&mut tx, globex).await;
    let line = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Web', 'web', $3, 'FAKE')",
    )
    .bind(line)
    .bind(globex)
    .bind(format!("web_{}", Uuid::now_v7()))
    .execute(&mut *tx)
    .await
    .unwrap();
    let insert = "INSERT INTO channel_line_sites (tenant_id, line_id, host) VALUES ($1, $2, $3)";
    sqlx::query(insert)
        .bind(globex)
        .bind(line)
        .bind("globex.example.com")
        .execute(&mut *tx)
        .await
        .unwrap();
    super::vantios_grants::enter_tenant(&mut tx, acme).await;
    let seen: i64 =
        sqlx::query_scalar("SELECT count(*) FROM channel_line_sites WHERE line_id = $1")
            .bind(line)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(seen, 0);
    // A row in its own name naming the foreign line, and one in the other company's name.
    for (tenant, expected) in [(acme, "23503"), (globex, "42501")] {
        sqlx::query("SAVEPOINT attempt")
            .execute(&mut *tx)
            .await
            .unwrap();
        let err = sqlx::query(insert)
            .bind(tenant)
            .bind(line)
            .bind("evil.example.com")
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some(expected), "{err}");
        sqlx::query("ROLLBACK TO SAVEPOINT attempt")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    // Rolled back on drop.
}
