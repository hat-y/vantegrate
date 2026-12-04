//! Last-administrator guard on muting writes (S26, T22, L53). The fixture tenant is created for
//! the test (acme and globex keep their admins): its only permanent `setup:manage` holder `boss`
//! has it through the group `admins`, so muting `setup:manage` there would lock the tenant out.

use super::*;

const ADMIN_SET: &str = "system_administrator";
const GROUP: &str = "admins";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn muting_setup_manage_is_refused_while_it_would_leave_no_permanent_manager() {
    let pool = sql().await;
    let (tid, slug) = (Uuid::now_v7(), key("t9m").replace('-', ""));
    let q = "INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'T9c2 fixture')";
    sqlx::query(q)
        .bind(tid)
        .bind(&slug)
        .execute(&pool)
        .await
        .unwrap();
    let (set_id, group_id) = (Uuid::now_v7(), Uuid::now_v7());
    let q = "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Admin')";
    sqlx::query(q)
        .bind(set_id)
        .bind(tid)
        .bind(ADMIN_SET)
        .execute(&pool)
        .await
        .unwrap();
    let q = "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'setup', 'setup', 512)";
    sqlx::query(q)
        .bind(Uuid::now_v7())
        .bind(tid)
        .bind(set_id)
        .execute(&pool)
        .await
        .unwrap();
    let q = "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Admins')";
    sqlx::query(q)
        .bind(group_id)
        .bind(tid)
        .bind(GROUP)
        .execute(&pool)
        .await
        .unwrap();
    let q = "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) VALUES ($1, $2, $3, $4)";
    sqlx::query(q)
        .bind(Uuid::now_v7())
        .bind(tid)
        .bind(group_id)
        .bind(set_id)
        .execute(&pool)
        .await
        .unwrap();
    let mut users = Vec::new();
    for _ in 0..2 {
        let (id, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        let q = "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'T9c2 User', true FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4";
        sqlx::query(q)
            .bind(id)
            .bind(tid)
            .bind(&email)
            .bind(env("CONTRACT_USERNAME"))
            .execute(&pool)
            .await
            .unwrap();
        users.push((id, email));
    }
    let q = "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, permission_set_group_id) VALUES ($1, $2, $3, $4)";
    sqlx::query(q)
        .bind(Uuid::now_v7())
        .bind(tid)
        .bind(users[0].0)
        .bind(group_id)
        .execute(&pool)
        .await
        .unwrap();
    let host = host(&slug);
    let boss = login(&host, &users[0].1, &env("CONTRACT_PASSWORD")).await;
    let second = login(&host, &users[1].1, &env("CONTRACT_PASSWORD")).await;
    let mk = key("mm");
    let one = format!("{MUTING}/{mk}");

    // Muting setup:manage at creation: refused, nothing written.
    let refused = mute(&host, &boss, &mk, GROUP, json!(["setup:manage"])).await;
    refused.assert_problem(409, "LAST_SETUP_MANAGER");
    call(Method::GET, &host, &one, Some(&boss), None)
        .await
        .assert_problem(404, "MUTING_SET_NOT_FOUND");
    // A harmless muting set is fine; replacing its mutes with setup:manage is refused and kept.
    mute(&host, &boss, &mk, GROUP, json!([]))
        .await
        .assert_status(201);
    let put = Some(json!({ "mutes": ["setup:manage"] }));
    call(Method::PUT, &host, &one, Some(&boss), put.clone())
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");
    let kept = call(Method::GET, &host, &one, Some(&boss), None).await;
    assert_eq!(kept.body["mutes"], json!([]), "{}", kept.body);
    assert!(me(&host, &boss).await.contains(&"setup:manage".to_string()));
    // A label edit takes no part in the guard.
    let rename = Some(json!({ "label": "Still fine" }));
    call(Method::PUT, &host, &one, Some(&boss), rename)
        .await
        .assert_status(200);

    // With a second permanent manager (a direct set) the same write passes; boss then loses it.
    let q = "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)";
    sqlx::query(q)
        .bind(Uuid::now_v7())
        .bind(tid)
        .bind(users[1].0)
        .bind(set_id)
        .execute(&pool)
        .await
        .unwrap();
    call(Method::PUT, &host, &one, Some(&boss), put)
        .await
        .assert_status(200);
    call(Method::GET, &host, &one, Some(&boss), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    // Deleting only gives capabilities back, never refused.
    call(Method::DELETE, &host, &one, Some(&second), None)
        .await
        .assert_status(204);
    assert!(me(&host, &boss).await.contains(&"setup:manage".to_string()));

    for t in [
        "refresh_tokens",
        "user_permission_set_groups",
        "user_permission_sets",
        "muting_permission_set_grants",
        "muting_permission_sets",
        "permission_set_group_components",
        "permission_set_groups",
        "permission_set_grants",
        "permission_sets",
        "users",
    ] {
        let sql = format!("DELETE FROM {t} WHERE tenant_id = $1");
        sqlx::query(&sql).bind(tid).execute(&pool).await.unwrap();
    }
    sqlx::query("DELETE FROM tenants WHERE id = $1")
        .bind(tid)
        .execute(&pool)
        .await
        .unwrap();
}
