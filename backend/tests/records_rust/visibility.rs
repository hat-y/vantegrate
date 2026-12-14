//! Record visibility (T9d, S24, ADR-0002 option C, ADR-0001 D30): OWD per object x ownership x role
//! hierarchy x bypass, on get / patch / delete / restore. A record the user cannot reach is the
//! same 404 as a missing one. Manual shares and sharing rules are in `sharing.rs`.

use super::*;

pub(crate) const ALL: [&str; 4] = ["read", "create", "edit", "delete"];

/// `POST /api/v1/roles` (the role key is made unique by the caller).
pub(crate) async fn role(host: &str, t: &str, key: &str, parent: Option<&str>) {
    let mut body = json!({ "key": key, "displayName": key });
    if let Some(parent) = parent {
        body["parentKey"] = json!(parent);
    }
    let res = call(Method::POST, host, "/api/v1/roles", Some(t), Some(body)).await;
    res.assert_status(201);
}

/// A fresh user (optionally in a role) holding `actions` on the object; token and user id.
pub(crate) async fn actor(
    host: &str,
    admin: &str,
    obj: &Value,
    role: Option<&str>,
    actions: &[&str],
) -> (String, Uuid) {
    let email = format!("{}@example.test", base("vis-user-"));
    let mut body = json!({ "email": email, "displayName": "Vis user" });
    if let Some(role) = role {
        body["roleKey"] = json!(role);
    }
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin),
        Some(body),
    )
    .await;
    res.assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password()).await;
    let token = login(host, &email, &password()).await;
    if !actions.is_empty() {
        grant_on(host, admin, &token, &resource(obj), actions).await;
    }
    let id = sub(&token);
    (token, id)
}

/// Sets the OWD of the object through the admin PATCH.
pub(crate) async fn set_owd(host: &str, admin: &str, obj: &Value, owd: &str) {
    let path = format!("{ADMIN_PATH}/objects/{}", obj["id"].as_str().unwrap());
    let res = call(
        Method::PATCH,
        host,
        &path,
        Some(admin),
        Some(json!({ "owd": owd })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["owd"], owd);
}

/// The four routes as one outcome each: (get, patch, delete, restore) answered 2xx?
/// Every call uses its own fresh record of `owner_token`; the status must be the success status
/// or exactly 404 `RECORD_NOT_FOUND` (never 403 or anything else).
pub(crate) async fn reach(
    host: &str,
    owner_token: &str,
    viewer: &str,
    obj: &Value,
) -> (bool, bool, bool, bool) {
    let fresh = || async { id_of(&create(host, owner_token, obj, json!({ "Name": "R" })).await) };
    let judge = |res: &Res, ok: u16| {
        if res.status.as_u16() == ok {
            true
        } else {
            res.assert_problem(404, "RECORD_NOT_FOUND");
            false
        }
    };
    let id = fresh().await;
    let read = judge(&get(host, viewer, obj, &id).await, 200);
    let edit = judge(
        &patch(host, viewer, obj, &id, json!({ "Name": "E" })).await,
        200,
    );
    let id = fresh().await;
    let delete = judge(&action(host, viewer, obj, &id, "delete").await, 204);
    let id = fresh().await;
    action(host, owner_token, obj, &id, "delete")
        .await
        .assert_status(204);
    let restore = judge(&action(host, viewer, obj, &id, "restore").await, 204);
    (read, edit, delete, restore)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn private_objects_show_a_manager_the_records_below_and_nobody_else() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let p = base("vis");
    // boss > mgr > rep, mgr > peer_role, and an unrelated top-level role.
    let (boss_r, mgr_r, rep_r) = (format!("{p}b"), format!("{p}m"), format!("{p}r"));
    let (peer_r, solo_r) = (format!("{p}p"), format!("{p}s"));
    role(&host, &admin, &boss_r, None).await;
    role(&host, &admin, &mgr_r, Some(&boss_r)).await;
    role(&host, &admin, &rep_r, Some(&mgr_r)).await;
    role(&host, &admin, &peer_r, Some(&mgr_r)).await;
    role(&host, &admin, &solo_r, None).await;
    let mk = |role: Option<String>| {
        let (host, admin, obj) = (host.clone(), admin.clone(), obj.clone());
        async move { actor(&host, &admin, &obj, role.as_deref(), &ALL).await }
    };
    let (boss, _) = mk(Some(boss_r.clone())).await;
    let (mgr, _) = mk(Some(mgr_r.clone())).await;
    let (rep, _) = mk(Some(rep_r.clone())).await;
    let (rep_twin, _) = mk(Some(rep_r.clone())).await; // same role as `rep`: no grant between them
    let (peer, _) = mk(Some(peer_r.clone())).await;
    let (solo, _) = mk(Some(solo_r.clone())).await;
    let (norole, _) = mk(None).await;

    // (viewer, label, expected [get, patch, delete, restore]) of the records `rep` owns.
    let all = (true, true, true, true);
    let none = (false, false, false, false);
    for (viewer, label, expected) in [
        (&rep, "owner", all),
        (&mgr, "direct manager", all),
        (&boss, "manager's manager", all),
        (&rep_twin, "same role", none),
        (&peer, "sibling role", none),
        (&solo, "unrelated role", none),
        (&norole, "no role", none),
    ] {
        let got = reach(&host, &rep, viewer, &obj).await;
        assert_eq!(got, expected, "viewing rep's record as {label}");
    }
    // The records `mgr` owns: nobody below sees them (the hierarchy only looks DOWN), the boss does.
    for (viewer, label, expected) in [
        (&mgr, "owner", all),
        (&boss, "boss", all),
        (&rep, "subordinate", none),
        (&peer, "subordinate's sibling", none),
        (&solo, "unrelated", none),
    ] {
        let got = reach(&host, &mgr, viewer, &obj).await;
        assert_eq!(got, expected, "viewing mgr's record as {label}");
    }
    // A manager still needs the capability: moving no role changes what `mgr` MAY do.
    let (read_only, _) = actor(&host, &admin, &obj, Some(&boss_r), &["read"]).await;
    let id = id_of(&create(&host, &rep, &obj, json!({ "Name": "R" })).await);
    get(&host, &read_only, &obj, &id).await.assert_status(200);
    patch(&host, &read_only, &obj, &id, json!({ "Name": "X" }))
        .await
        .assert_problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_org_wide_default_decides_what_strangers_may_read_and_write() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    assert_eq!(obj["owd"], "private", "the default is private");
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (stranger, _) = actor(&host, &admin, &obj, None, &ALL).await;

    // (owd, stranger reads, stranger writes: patch / delete / restore)
    let expected = [
        ("private", (false, false, false, false)),
        ("public_read", (true, false, false, false)),
        ("public_read_write", (true, true, true, true)),
    ];
    for (owd, want) in expected {
        set_owd(&host, &admin, &obj, owd).await;
        let got = reach(&host, &owner, &stranger, &obj).await;
        assert_eq!(got, want, "owd {owd}");
        // The owner is never worse off than a stranger.
        assert_eq!(
            reach(&host, &owner, &owner, &obj).await,
            (true, true, true, true)
        );
    }
    // Back to private: a record that was readable is hidden again at once.
    set_owd(&host, &admin, &obj, "public_read").await;
    let id = id_of(&create(&host, &owner, &obj, json!({ "Name": "Shown" })).await);
    get(&host, &stranger, &obj, &id).await.assert_status(200);
    set_owd(&host, &admin, &obj, "private").await;
    get(&host, &stranger, &obj, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // OWD is per object: another object stays private.
    let other = object(&host, &admin, &[]).await;
    set_owd(&host, &admin, &obj, "public_read_write").await;
    grant_on(&host, &admin, &stranger, &resource(&other), &["read"]).await;
    grant_on(&host, &admin, &owner, &resource(&other), &["create"]).await;
    let theirs = id_of(&create(&host, &owner, &other, json!({ "Name": "O" })).await);
    assert_eq!(other["owd"], "private");
    get(&host, &stranger, &other, &theirs)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn view_all_and_modify_all_still_skip_the_filter() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (viewer, _) = actor(
        &host,
        &admin,
        &obj,
        None,
        &["read", "edit", "delete", "view_all"],
    )
    .await;
    let (manager, _) = actor(
        &host,
        &admin,
        &obj,
        None,
        &["read", "edit", "delete", "modify_all"],
    )
    .await;
    assert_eq!(
        reach(&host, &owner, &viewer, &obj).await,
        (true, false, false, false),
        "view_all reads, never writes"
    );
    assert_eq!(
        reach(&host, &owner, &manager, &obj).await,
        (true, true, true, true)
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn changing_a_role_changes_only_what_the_user_sees() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let (boss_r, rep_r) = (base("vism"), base("visr"));
    role(&host, &admin, &boss_r, None).await;
    role(&host, &admin, &rep_r, None).await;
    let (boss, _) = actor(&host, &admin, &obj, Some(&boss_r), &ALL).await;
    let (rep, _) = actor(&host, &admin, &obj, Some(&rep_r), &ALL).await;
    let id = id_of(&create(&host, &rep, &obj, json!({ "Name": "R" })).await);
    get(&host, &boss, &obj, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // Move rep under boss: the boss sees it at once (closure kept in step, T9b1).
    let path = format!("/api/v1/roles/{rep_r}/parent");
    let moved = call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "parentKey": boss_r })),
    )
    .await;
    moved.assert_status(200);
    get(&host, &boss, &obj, &id).await.assert_status(200);
    // Unattach it again: hidden again.
    let moved = call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "parentKey": null })),
    )
    .await;
    moved.assert_status(200);
    get(&host, &boss, &obj, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
}
