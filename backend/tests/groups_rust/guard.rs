//! Last-administrator guard on group writes (T9c1, S26, L53). Every test works in its OWN tenant
//! (acme and globex keep their admins, so a 409 here also proves the guard is tenant-scoped).
//! Users, sets and assignments are built with superuser SQL; the writes under test go through HTTP.
//! The guard refuses a write only when it takes the tenant from having a PERMANENT (non-expiring)
//! `setup:manage` holder to having none; a tenant that only has expiring managers still does
//! unrelated writes.

use super::*;

const ADMIN_SET: &str = "system_administrator";
const GROUP: &str = "admins";

struct Fx {
    host: String,
    pool: sqlx::PgPool,
    tid: Uuid,
    /// The tenant's first user: holds `setup:manage` only through the group `admins`.
    boss: (Uuid, String),
}

impl Fx {
    /// A tenant whose only manager `boss` holds `setup:manage` through the group `admins`
    /// (component set `system_administrator`), permanently.
    async fn new() -> Fx {
        let pool = sql().await;
        let (tid, slug) = (Uuid::now_v7(), key("t9c").replace('-', ""));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'T9c fixture')")
            .bind(tid)
            .bind(&slug)
            .execute(&pool)
            .await
            .unwrap();
        let set_id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Admin')",
        )
        .bind(set_id)
        .bind(tid)
        .bind(ADMIN_SET)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'setup', 'setup', 512)")
            .bind(Uuid::now_v7()).bind(tid).bind(set_id).execute(&pool).await.unwrap();
        let group_id = Uuid::now_v7();
        sqlx::query("INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Admins')")
            .bind(group_id).bind(tid).bind(GROUP).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) VALUES ($1, $2, $3, $4)")
            .bind(Uuid::now_v7()).bind(tid).bind(group_id).bind(set_id).execute(&pool).await.unwrap();
        let mut fx = Fx {
            host: host(&slug),
            pool,
            tid,
            boss: (Uuid::nil(), String::new()),
        };
        let (id, email) = fx.insert_user().await;
        fx.member(id, GROUP, "NULL").await;
        let token = login(&fx.host, &email, &env("CONTRACT_PASSWORD")).await;
        fx.boss = (id, token);
        fx
    }

    /// A user with the fixture admin's password hash; `(id, email)`.
    async fn insert_user(&self) -> (Uuid, String) {
        let (id, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'T9c User', true FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4")
            .bind(id).bind(self.tid).bind(&email).bind(env("CONTRACT_USERNAME"))
            .execute(&self.pool).await.unwrap();
        (id, email)
    }

    /// Replaces the user's membership of `group` with one expiring at the SQL expression `exp`.
    async fn member(&self, user: Uuid, group: &str, exp: &str) {
        sqlx::query("DELETE FROM user_permission_set_groups WHERE user_id = $1")
            .bind(user)
            .execute(&self.pool)
            .await
            .unwrap();
        sqlx::query(&format!("INSERT INTO user_permission_set_groups (id, tenant_id, user_id, permission_set_group_id, expiration_date) SELECT $1, $2, $3, id, {exp} FROM permission_set_groups WHERE tenant_id = $2 AND key = $4"))
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(group).execute(&self.pool).await.unwrap();
    }

    /// Gives the user the admin set directly, expiring at the SQL expression `exp`.
    async fn hold(&self, user: Uuid, exp: &str) {
        sqlx::query(&format!("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) SELECT $1, $2, $3, id, {exp} FROM permission_sets WHERE tenant_id = $2 AND key = $4"))
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(ADMIN_SET).execute(&self.pool).await.unwrap();
    }

    async fn call(&self, m: Method, path: &str, body: Option<Value>) -> Res {
        call(m, &self.host, path, Some(&self.boss.1), body).await
    }

    async fn snapshot(&self) -> Value {
        let g = self
            .call(
                Method::GET,
                &format!("/api/v1/permission-set-groups/{GROUP}"),
                None,
            )
            .await;
        let a = self
            .call(
                Method::GET,
                &format!("/api/v1/permission-set-groups/{GROUP}/assignments"),
                None,
            )
            .await;
        json!([g.body, a.body])
    }

    async fn drop_tenant(self) {
        for t in [
            "refresh_tokens",
            "user_permission_set_groups",
            "user_permission_sets",
            "permission_set_group_components",
            "permission_set_groups",
            "permission_set_grants",
            "permission_sets",
            "users",
        ] {
            sqlx::query(&format!("DELETE FROM {t} WHERE tenant_id = $1"))
                .bind(self.tid)
                .execute(&self.pool)
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM tenants WHERE id = $1")
            .bind(self.tid)
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_only_manager_through_a_group_cannot_lose_it_by_any_group_write() {
    let fx = Fx::new().await;
    let boss = fx.boss.0;
    let g = format!("/api/v1/permission-set-groups/{GROUP}");
    let m = format!("/api/v1/users/{boss}/permission-set-groups/{GROUP}");
    let before = fx.snapshot().await;
    let soon = json!({ "expirationDate": iso(60_000) });

    let attempts = [
        (
            Method::DELETE,
            format!("{g}/components"),
            Some(json!({ "setKey": ADMIN_SET })),
        ),
        (Method::DELETE, g.clone(), None),
        (Method::DELETE, m.clone(), None),
        (Method::PATCH, m.clone(), Some(soon.clone())),
        (Method::POST, m.clone(), Some(soon)),
    ];
    for (method, path, body) in attempts {
        let res = fx.call(method.clone(), &path, body).await;
        res.assert_problem(409, "LAST_SETUP_MANAGER");
        assert_eq!(res.body["status"], 409, "{method} {path}");
    }
    // Nothing changed (components, label, updated_at, membership), and the boss still manages.
    assert_eq!(fx.snapshot().await, before);
    assert!(
        me(&fx.host, &fx.boss.1)
            .await
            .contains(&"setup:manage".to_string())
    );

    // Writes that cannot remove the capability pass: label edit, adding a component, a new
    // unrelated group, re-joining without an expiration.
    let res = fx
        .call(Method::PUT, &g, Some(json!({ "label": "Renamed" })))
        .await;
    res.assert_status(200);
    let extra = key("gs");
    set(&fx.host, &fx.boss.1, &extra, json!(["orders:read"])).await;
    let body = json!({ "setKey": extra });
    fx.call(Method::POST, &format!("{g}/components"), Some(body.clone()))
        .await
        .assert_status(200);
    fx.call(Method::DELETE, &format!("{g}/components"), Some(body))
        .await
        .assert_status(200);
    let other = key("gr");
    group(&fx.host, &fx.boss.1, &other, &[&extra]).await;
    fx.call(
        Method::DELETE,
        &format!("/api/v1/permission-set-groups/{other}"),
        None,
    )
    .await
    .assert_status(204);
    fx.call(Method::POST, &m, Some(json!({ "expirationDate": null })))
        .await
        .assert_status(204);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn with_another_permanent_manager_the_same_group_writes_succeed() {
    let fx = Fx::new().await;
    let boss = fx.boss.0;
    // A second manager that does not depend on the group: permanent, through the set directly.
    let (second, second_email) = fx.insert_user().await;
    fx.hold(second, "NULL").await;
    let g = format!("/api/v1/permission-set-groups/{GROUP}");
    let m = format!("/api/v1/users/{boss}/permission-set-groups/{GROUP}");

    fx.call(
        Method::PATCH,
        &m,
        Some(json!({ "expirationDate": iso(60_000) })),
    )
    .await
    .assert_status(200);
    fx.call(Method::DELETE, &m, None).await.assert_status(204);
    // The boss lost the capability with the membership; the second manager carries on.
    let st = login(&fx.host, &second_email, &env("CONTRACT_PASSWORD")).await;
    call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/users/{boss}/permission-set-groups/{GROUP}"),
        Some(&st),
        None,
    )
    .await
    .assert_status(204);
    let body = Some(json!({ "setKey": ADMIN_SET }));
    call(
        Method::DELETE,
        &fx.host,
        &format!("{g}/components"),
        Some(&st),
        body,
    )
    .await
    .assert_status(200);
    call(Method::DELETE, &fx.host, &g, Some(&st), None)
        .await
        .assert_status(204);
    assert!(
        me(&fx.host, &st)
            .await
            .contains(&"setup:manage".to_string())
    );
    // Now the direct hold is the last source: the second manager cannot drop it.
    let own = format!("/api/v1/users/{second}/permission-sets/{ADMIN_SET}");
    call(Method::DELETE, &fx.host, &own, Some(&st), None)
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");
    fx.drop_tenant().await;
}

/// L53: the guard compares permanent managers before and after the write. A permanent manager
/// removed while a merely expiring one remains still leaves zero permanent ones: refused. With NO
/// permanent manager at all, a write cannot reduce them, so unrelated writes (and removals of
/// the group the expiring manager does not depend on) pass.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_a_write_that_reduces_the_permanent_managers_to_zero_is_refused() {
    let fx = Fx::new().await;
    let boss = fx.boss.0;
    let (expiring, expiring_email) = fx.insert_user().await;
    fx.hold(expiring, "now() + interval '1 day'").await;
    let g = format!("/api/v1/permission-set-groups/{GROUP}");
    let m = format!("/api/v1/users/{boss}/permission-set-groups/{GROUP}");

    // One permanent manager (boss) and one expiring: taking the permanent one away is refused.
    fx.call(Method::DELETE, &m, None)
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");
    fx.call(Method::DELETE, &g, None)
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");

    // Only an expiring manager left (the boss's membership expires): not a reduction, so
    // unrelated writes and even removing the boss's source pass.
    fx.member(boss, GROUP, "now() + interval '1 day'").await;
    let tok = login(&fx.host, &expiring_email, &env("CONTRACT_PASSWORD")).await;
    let (other, extra) = (key("gr"), key("gs"));
    set(&fx.host, &tok, &extra, json!(["orders:read"])).await;
    group(&fx.host, &tok, &other, &[&extra]).await;
    let body = Some(json!({ "setKey": extra }));
    let comps = format!("/api/v1/permission-set-groups/{other}/components");
    call(Method::DELETE, &fx.host, &comps, Some(&tok), body)
        .await
        .assert_status(200);
    call(
        Method::PUT,
        &fx.host,
        &format!("/api/v1/permission-set-groups/{other}"),
        Some(&tok),
        Some(json!({ "label": "y" })),
    )
    .await
    .assert_status(200);
    call(
        Method::DELETE,
        &fx.host,
        &format!("/api/v1/permission-set-groups/{other}"),
        Some(&tok),
        None,
    )
    .await
    .assert_status(204);
    let body = Some(json!({ "expirationDate": iso(120_000) }));
    call(Method::PATCH, &fx.host, &m, Some(&tok), body)
        .await
        .assert_status(200);
    fx.drop_tenant().await;
}
