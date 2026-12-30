//! Who can hand out the Laboratory: only a person who already has it. A company administrator
//! (`setup:manage`) without it cannot reach it by any route, for themselves or for anybody else.

use super::*;

const SETS: &str = "/api/v1/permission-sets";
const GROUPS: &str = "/api/v1/permission-set-groups";
const MUTING: &str = "/api/v1/muting-permission-sets";
const PEOPLE: &str = "/api/v1/admin/users";
const GRANT: &str = "tool.agent-lab:execute";
/// The other tools of the Laboratory (L7a, S47; L10a, S70): handed out by the same rule, each on
/// its own.
const OTHERS: [&str; 3] = [
    "tool.agent-lab-run:execute",
    "tool.agent-lab-settings:execute",
    "tool.agent-lab-publish:execute",
];
const REFUSED: &str = "PLATFORM_PERMISSION";

fn of(user: Uuid, kind: &str, key: &str) -> String {
    format!("/api/v1/users/{user}/{kind}/{key}")
}

/// A company with a Vantegrate person (`holder`), its own administrator (`admin`) and a plain
/// person, plus a set that carries the Laboratory (`carrier`).
struct Company {
    t: Tenant,
    holder: (Uuid, String),
    admin: (Uuid, String),
    person: (Uuid, String),
    carrier: String,
}

impl Company {
    async fn new() -> Company {
        let t = Tenant::new(&[]).await;
        let holder = t.manager(&[LAB]).await;
        let admin = t.manager(&["login-as"]).await;
        let person = t.user(&[]).await;
        let carrier = key("carrier-");
        let c = Company {
            t,
            holder,
            admin,
            person,
            carrier,
        };
        let body = json!({ "key": c.carrier, "label": "Lab", "grants": [GRANT] });
        c.does(&c.holder, Method::POST, SETS, body).await;
        c
    }

    async fn send(&self, who: &(Uuid, String), m: Method, path: &str, body: Value) -> Res {
        self.t.call(m, path, Some(&who.1), Some(body)).await
    }

    async fn does(&self, who: &(Uuid, String), m: Method, path: &str, body: Value) {
        let res = self.send(who, m, path, body).await;
        assert!(
            res.status.is_success(),
            "{path} {} {}",
            res.status,
            res.body
        );
    }

    /// The administrator is refused, and the write left nothing behind.
    async fn refuses(&self, m: Method, path: &str, body: Value) {
        let before = self.stored().await;
        let res = self.send(&self.admin, m, path, body).await;
        res.refused(403, REFUSED);
        assert_eq!(self.stored().await, before, "{path}");
    }

    /// Everything these routes write, as text.
    async fn stored(&self) -> String {
        sqlx::query_scalar(
            "SELECT concat_ws('|', \
               (SELECT string_agg(s.key, ',' ORDER BY s.key) FROM permission_sets s WHERE s.tenant_id = $1), \
               (SELECT string_agg(g::text, ',' ORDER BY g.id) FROM permission_set_grants g WHERE g.tenant_id = $1), \
               (SELECT string_agg(g::text, ',' ORDER BY g.id) FROM permission_set_groups g WHERE g.tenant_id = $1), \
               (SELECT string_agg(c::text, ',' ORDER BY c.id) FROM permission_set_group_components c WHERE c.tenant_id = $1), \
               (SELECT string_agg(m::text, ',' ORDER BY m.id) FROM muting_permission_set_grants m WHERE m.tenant_id = $1), \
               (SELECT string_agg(a::text, ',' ORDER BY a.id) FROM user_permission_sets a WHERE a.tenant_id = $1), \
               (SELECT string_agg(a::text, ',' ORDER BY a.id) FROM user_permission_set_groups a WHERE a.tenant_id = $1), \
               (SELECT string_agg(u.email || u.is_active, ',' ORDER BY u.id) FROM users u WHERE u.tenant_id = $1))",
        )
        .bind(self.t.id)
        .fetch_one(&self.t.pool)
        .await
        .unwrap()
    }

    async fn lab(&self, who: &(Uuid, String)) -> u16 {
        self.t.get(&who.1, AGENTS).await.status.as_u16()
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_put_it_in_a_set() {
    let c = Company::new().await;
    let with = |k: &str| json!({ "key": k, "label": "Mío", "grants": ["setup:manage", GRANT] });
    c.refuses(Method::POST, SETS, with("mine")).await;

    let plain = json!({ "key": "mine", "label": "Mío", "grants": ["setup:manage"] });
    c.does(&c.admin, Method::POST, SETS, plain).await;
    let mine = format!("{SETS}/mine");
    let grants = json!({ "grants": ["setup:manage", GRANT] });
    c.refuses(Method::PUT, &mine, grants).await;

    // What does not hand it out still works, also on the set that already carries it.
    let carrier = format!("{SETS}/{}", c.carrier);
    let same = json!({ "label": "Otro nombre", "grants": [GRANT, "tool.login-as:execute"] });
    c.does(&c.admin, Method::PUT, &carrier, same).await;
    let without = json!({ "grants": ["tool.login-as:execute"] });
    c.does(&c.admin, Method::PUT, &carrier, without).await;
    c.refuses(Method::PUT, &carrier, json!({ "grants": [GRANT] }))
        .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_assign_a_set_that_carries_it() {
    let c = Company::new().await;
    for user in [c.admin.0, c.person.0] {
        let path = of(user, "permission-sets", &c.carrier);
        c.refuses(Method::POST, &path, json!({})).await;
    }
    let invite = |keys: Value| {
        json!({ "name": "Nueva", "email": format!("{}@example.com", key("n")),
                "permissionSetKeys": keys, "sendInvitation": false })
    };
    c.refuses(Method::POST, PEOPLE, invite(json!([c.carrier])))
        .await;
    c.does(&c.admin, Method::POST, PEOPLE, invite(json!([])))
        .await;
    assert_eq!(c.lab(&c.admin).await, 403);
    assert_eq!(c.lab(&c.person).await, 403);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_reach_it_through_a_group() {
    let c = Company::new().await;
    let group = |k: &str, sets: Value| json!({ "key": k, "label": "G", "initialSets": sets });
    c.refuses(Method::POST, GROUPS, group("planted", json!([c.carrier])))
        .await;
    c.does(&c.admin, Method::POST, GROUPS, group("mine", json!([])))
        .await;
    let components = format!("{GROUPS}/mine/components");
    c.refuses(Method::POST, &components, json!({ "setKey": c.carrier }))
        .await;

    // A group of Vantegrate's that carries it, muted.
    c.does(
        &c.holder,
        Method::POST,
        GROUPS,
        group("theirs", json!([c.carrier])),
    )
    .await;
    let theirs = of(c.admin.0, "permission-set-groups", "theirs");
    c.refuses(Method::POST, &theirs, json!({})).await;
    let mute = json!({ "key": "quiet", "label": "Q", "permissionSetGroupKey": "theirs", "mutes": [GRANT] });
    c.does(&c.holder, Method::POST, MUTING, mute).await;
    // Being in it, muted, would only wait for somebody to take the muting away.
    c.refuses(Method::POST, &theirs, json!({})).await;
    c.does(&c.holder, Method::POST, &theirs, json!({})).await;
    assert_eq!(c.lab(&c.admin).await, 403);
    let quiet = format!("{MUTING}/quiet");
    c.refuses(Method::PUT, &quiet, json!({ "mutes": [] })).await;
    c.refuses(Method::DELETE, &quiet, Value::Null).await;
    assert_eq!(c.lab(&c.admin).await, 403);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_make_it_last_longer() {
    let c = Company::new().await;
    let until = |date: &str| json!({ "expirationDate": date });
    let direct = of(c.admin.0, "permission-sets", &c.carrier);
    c.does(
        &c.holder,
        Method::POST,
        &direct,
        until("2090-01-01T00:00:00Z"),
    )
    .await;
    // Holding it, they may do as the rest of its holders; once it lapsed they may not renew it.
    assert_eq!(c.lab(&c.admin).await, 200);
    sqlx::query(
        "UPDATE user_permission_sets SET expiration_date = now() - interval '1 hour' \
         WHERE user_id = $1 AND expiration_date IS NOT NULL",
    )
    .bind(c.admin.0)
    .execute(&c.t.pool)
    .await
    .unwrap();
    assert_eq!(c.lab(&c.admin).await, 403);
    c.refuses(Method::PATCH, &direct, json!({ "expirationDate": null }))
        .await;

    // Nor stretch the time another person was given; shortening it is fine.
    let other = of(c.person.0, "permission-sets", &c.carrier);
    c.does(
        &c.holder,
        Method::POST,
        &other,
        until("2090-01-01T00:00:00Z"),
    )
    .await;
    c.refuses(Method::PATCH, &other, until("2091-01-01T00:00:00Z"))
        .await;
    c.does(
        &c.admin,
        Method::PATCH,
        &other,
        until("2089-01-01T00:00:00Z"),
    )
    .await;
    c.does(&c.admin, Method::DELETE, &other, Value::Null).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_take_the_account_of_a_person_who_has_it() {
    let c = Company::new().await;
    let email = |user: Uuid| format!("{PEOPLE}/{user}/email");
    let to = json!({ "email": format!("{}@example.com", key("grab")) });
    c.refuses(Method::POST, &email(c.holder.0), to.clone())
        .await;
    let pending: i64 =
        sqlx::query_scalar("SELECT count(*) FROM password_tokens WHERE user_id = $1")
            .bind(c.holder.0)
            .fetch_one(&c.t.pool)
            .await
            .unwrap();
    assert_eq!(pending, 0);
    let res = c.send(&c.admin, Method::POST, &email(c.person.0), to).await;
    assert_ne!(res.body["code"], REFUSED, "a plain person: {}", res.body);

    // A deactivated holder comes back only by the hand of another holder.
    let off = format!("{PEOPLE}/{}/deactivate", c.holder.0);
    let on = format!("{PEOPLE}/{}/reactivate", c.holder.0);
    c.does(&c.admin, Method::POST, &off, Value::Null).await;
    c.refuses(Method::POST, &on, Value::Null).await;
    let other = c.t.manager(&[LAB]).await;
    c.does(&other, Method::POST, &on, Value::Null).await;

    // «Ver como» a person who has it would open it too.
    let lab_only = c.t.user(&[LAB]).await;
    let view = format!("{PEOPLE}/{}/login-as", lab_only.0);
    c.refuses(Method::POST, &view, Value::Null).await;
    let view = format!("{PEOPLE}/{}/login-as", c.person.0);
    c.does(&c.admin, Method::POST, &view, Value::Null).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_who_has_it_can_hand_it_out() {
    let c = Company::new().await;
    let direct = of(c.person.0, "permission-sets", &c.carrier);
    c.does(&c.holder, Method::POST, &direct, json!({})).await;
    assert_eq!(c.lab(&c.person).await, 200);
    let mine = json!({ "key": "second", "label": "Dos", "grants": [GRANT] });
    c.does(&c.holder, Method::POST, SETS, mine).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_email_change_asked_before_the_person_got_it_no_longer_works() {
    let c = Company::new().await;
    let old: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(c.person.0)
        .fetch_one(&c.t.pool)
        .await
        .unwrap();
    let link = |by: Uuid| {
        let token = format!("{0}{0}", Uuid::now_v7().simple());
        let pool = c.t.pool.clone();
        let (tenant, person) = (c.t.id, c.person.0);
        async move {
            sqlx::query(
                "INSERT INTO password_tokens \
                 (id, tenant_id, user_id, purpose, token_hash, expires_at, created_by, new_email) \
                 VALUES ($1, $2, $3, 'email_change', encode(sha256($4::text::bytea), 'hex'), \
                         now() + interval '1 day', $5, $6)",
            )
            .bind(Uuid::now_v7())
            .bind(tenant)
            .bind(person)
            .bind(&token)
            .bind(by)
            .bind(format!("{}@example.com", key("grab")))
            .execute(&pool)
            .await
            .unwrap();
            json!({ "token": token })
        }
    };
    let confirm = "/api/v1/auth/email-change/confirm";
    let by_admin = link(c.admin.0).await;
    let direct = of(c.person.0, "permission-sets", &c.carrier);
    c.does(&c.holder, Method::POST, &direct, json!({})).await;
    let res = c.t.call(Method::POST, confirm, None, Some(by_admin)).await;
    res.refused(410, "LINK_INVALID");
    let now: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(c.person.0)
        .fetch_one(&c.t.pool)
        .await
        .unwrap();
    assert_eq!(now, old);

    // Their own change, or one asked by a person who has it, goes on.
    for by in [c.person.0, c.holder.0] {
        let body = link(by).await;
        let res = c.t.call(Method::POST, confirm, None, Some(body)).await;
        assert_eq!(res.status.as_u16(), 204, "{}", res.body);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_open_view_ends_when_the_person_gets_it() {
    let c = Company::new().await;
    let view = format!("{PEOPLE}/{}/login-as", c.person.0);
    let res = c.send(&c.admin, Method::POST, &view, Value::Null).await;
    let token = res.ok()["accessToken"].as_str().unwrap().to_string();
    assert_eq!(c.t.get(&token, AGENTS).await.status.as_u16(), 403);
    let direct = of(c.person.0, "permission-sets", &c.carrier);
    c.does(&c.holder, Method::POST, &direct, json!({})).await;
    assert_eq!(c.t.get(&token, AGENTS).await.status.as_u16(), 401);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_without_it_cannot_extend_a_group_membership() {
    let c = Company::new().await;
    let body = json!({ "key": "theirs", "label": "G", "initialSets": [c.carrier] });
    c.does(&c.holder, Method::POST, GROUPS, body).await;
    let membership = of(c.person.0, "permission-set-groups", "theirs");
    let until = json!({ "expirationDate": "2090-01-01T00:00:00Z" });
    c.does(&c.holder, Method::POST, &membership, until).await;
    let forever = json!({ "expirationDate": null });
    c.refuses(Method::PATCH, &membership, forever).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn running_and_settings_are_handed_out_only_by_who_has_each() {
    let c = Company::new().await;
    // The holder of the first one only is no better than the administrator for the others.
    let vantegrate = c.t.manager(&[LAB, RUN, SET, PUBLISH]).await;
    // S70: nor do the three of before hand out publishing.
    let three = c.t.manager(&[LAB, RUN, SET]).await;
    let publish = json!({ "key": "publish-by-three", "label": "P", "grants": [OTHERS[2]] });
    c.send(&three, Method::POST, SETS, publish)
        .await
        .refused(403, REFUSED);
    for (i, grant) in OTHERS.into_iter().enumerate() {
        let set = json!({ "key": format!("other-{i}"), "label": "O", "grants": [grant] });
        for who in [&c.admin, &c.holder] {
            let res = c.send(who, Method::POST, SETS, set.clone()).await;
            res.refused(403, REFUSED);
        }
        c.does(&vantegrate, Method::POST, SETS, set).await;
        let mine = of(c.person.0, "permission-sets", &format!("other-{i}"));
        for who in [&c.admin, &c.holder] {
            let res = c.send(who, Method::POST, &mine, json!({})).await;
            res.refused(403, REFUSED);
        }
        c.does(&vantegrate, Method::POST, &mine, json!({})).await;
    }
}
