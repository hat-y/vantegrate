//! The Recycle Bin (`GET .../records?deleted=true`, follow-up of L183, ADR-0001 D66): the deleted
//! rows of an object under the rules of the restore route (needs `delete`, WRITE visibility),
//! offset envelope, newest deletion first; a restored row leaves the bin.

use super::list_filters::{names, qs};
use super::*;

async fn bin(host: &str, t: &str, obj: &Value, extra: &[(&str, &str)]) -> Res {
    let mut pairs = vec![("deleted", "true")];
    pairs.extend_from_slice(extra);
    let path = format!("{}{}", records(obj), qs(&pairs));
    call(Method::GET, host, &path, Some(t), None).await
}

async fn live(host: &str, t: &str, obj: &Value) -> Vec<String> {
    let path = format!("{}?limit=100", records(obj));
    names(&call(Method::GET, host, &path, Some(t), None).await)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bin_lists_only_deleted_rows_newest_deletion_first_and_restore_empties_it() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let me = new_user(&host, &admin).await;
    grant_on(
        &host,
        &admin,
        &me,
        &resource(&obj),
        &["read", "create", "edit", "delete"],
    )
    .await;
    let mut ids = Vec::new();
    for name in ["a", "b", "c", "keep"] {
        ids.push(id_of(
            &create(&host, &me, &obj, json!({ "Name": name })).await,
        ));
    }
    // Deletion order b, a, c: the bin is ordered by deletion, not by creation.
    for i in [1, 0, 2] {
        action(&host, &me, &obj, &ids[i], "delete")
            .await
            .assert_status(204);
    }
    let all = bin(&host, &me, &obj, &[("pageSize", "100")]).await;
    all.assert_status(200);
    let order: Vec<&str> = all.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["data"]["Name"].as_str().unwrap())
        .collect();
    assert_eq!(order, ["c", "a", "b"]);
    assert_eq!(all.body["total"], 3);
    assert_eq!(all.body["page"], 1);
    assert!(all.body["items"][0]["deletedAt"].is_string());
    assert!(all.body.get("nextCursor").is_none());
    // Offset paging.
    let p2 = bin(&host, &me, &obj, &[("pageSize", "2"), ("page", "2")]).await;
    assert_eq!(names(&p2), ["b"]);
    assert_eq!(p2.body["total"], 3);
    // The live list never shows them and `deleted=false` is the live list.
    assert_eq!(live(&host, &me, &obj).await, ["keep"]);
    let off = call(
        Method::GET,
        &host,
        &format!("{}?deleted=false&limit=100", records(&obj)),
        Some(&me),
        None,
    )
    .await;
    assert_eq!(names(&off), ["keep"]);
    // Restore: the row leaves the bin and returns to the list.
    action(&host, &me, &obj, &ids[0], "restore")
        .await
        .assert_status(204);
    let after = bin(&host, &me, &obj, &[("pageSize", "100")]).await;
    assert_eq!(names(&after), ["b", "c"]);
    assert_eq!(after.body["total"], 2);
    assert_eq!(live(&host, &me, &obj).await, ["a", "keep"]);
    // A deleted record stays a 404 on the detail.
    get(&host, &me, &obj, &ids[1])
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bin_shows_what_the_user_could_restore_and_nothing_else() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let res = resource(&obj);
    let all = ["read", "create", "edit", "delete"];
    let (owner, peer, viewer, manager) = (
        new_user(&host, &admin).await,
        new_user(&host, &admin).await,
        new_user(&host, &admin).await,
        new_user(&host, &admin).await,
    );
    grant_on(&host, &admin, &owner, &res, &all).await;
    grant_on(&host, &admin, &peer, &res, &all).await;
    grant_on(
        &host,
        &admin,
        &viewer,
        &res,
        &["read", "edit", "delete", "view_all"],
    )
    .await;
    grant_on(
        &host,
        &admin,
        &manager,
        &res,
        &["read", "edit", "delete", "modify_all"],
    )
    .await;
    let mine = id_of(&create(&host, &owner, &obj, json!({ "Name": "owner-row" })).await);
    let theirs = id_of(&create(&host, &peer, &obj, json!({ "Name": "peer-row" })).await);
    for (who, id) in [(&owner, &mine), (&peer, &theirs)] {
        action(&host, who, &obj, id, "delete")
            .await
            .assert_status(204);
    }
    let q = [("pageSize", "100")];
    assert_eq!(names(&bin(&host, &owner, &obj, &q).await), ["owner-row"]);
    assert_eq!(names(&bin(&host, &peer, &obj, &q).await), ["peer-row"]);
    // view_all reads but cannot restore (404 on restore), so the bin shows it nothing.
    action(&host, &viewer, &obj, &mine, "restore")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    let seen = bin(&host, &viewer, &obj, &q).await;
    assert_eq!(names(&seen), Vec::<String>::new());
    assert_eq!(seen.body["total"], 0);
    // modify_all restores everything, so it sees everything.
    assert_eq!(
        names(&bin(&host, &manager, &obj, &q).await),
        ["owner-row", "peer-row"]
    );
    // Search narrows inside what is visible.
    assert_eq!(
        names(&bin(&host, &manager, &obj, &[("q", "peer")]).await),
        ["peer-row"]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bin_needs_delete_and_rejects_cursor_and_bad_values() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let reader = new_user(&host, &admin).await;
    grant_on(&host, &admin, &reader, &resource(&obj), &["read", "create"]).await;
    let res = bin(&host, &reader, &obj, &[]).await;
    res.assert_problem(403, "FORBIDDEN");
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains(&format!("{}:delete", resource(&obj)))
    );
    let anonymous = call(
        Method::GET,
        &host,
        &format!("{}?deleted=true", records(&obj)),
        None,
        None,
    )
    .await;
    assert_eq!(anonymous.status.as_u16(), 401);
    let deleter = new_user(&host, &admin).await;
    grant_on(&host, &admin, &deleter, &resource(&obj), &["delete"]).await;
    bin(&host, &deleter, &obj, &[("cursor", "abc")])
        .await
        .assert_problem(400, "INVALID_QUERY");
    let path = format!("{}?deleted=maybe", records(&obj));
    call(Method::GET, &host, &path, Some(&deleter), None)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bin_of_one_tenant_never_shows_the_rows_of_another() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (a_admin, g_admin) = (admin(&acme).await, admin(&globex).await);
    let a_obj = object(&acme, &a_admin, &[]).await;
    let a = new_user(&acme, &a_admin).await;
    grant_on(
        &acme,
        &a_admin,
        &a,
        &resource(&a_obj),
        &["read", "create", "delete"],
    )
    .await;
    let id = id_of(&create(&acme, &a, &a_obj, json!({ "Name": "acme-gone" })).await);
    action(&acme, &a, &a_obj, &id, "delete")
        .await
        .assert_status(204);
    // The twin object (same api name) in globex has its own, empty bin.
    let body = json!({ "apiName": a_obj["apiName"].as_str().unwrap().trim_end_matches("__c"),
                       "label": "Twin", "pluralLabel": "Twins" });
    let made = call(
        Method::POST,
        &globex,
        &format!("{ADMIN_PATH}/objects"),
        Some(&g_admin),
        Some(body),
    )
    .await;
    made.assert_status(201);
    let g_obj = made.body;
    let g = new_user(&globex, &g_admin).await;
    grant_on(
        &globex,
        &g_admin,
        &g,
        &resource(&g_obj),
        &["read", "create", "delete"],
    )
    .await;
    let theirs = bin(&globex, &g, &g_obj, &[]).await;
    assert_eq!(names(&theirs), Vec::<String>::new());
    assert_eq!(theirs.body["total"], 0);
    // The acme token means nothing on the other host.
    let crossed = bin(&globex, &a, &g_obj, &[]).await;
    assert!(
        matches!(crossed.status.as_u16(), 401 | 403 | 404),
        "{}",
        crossed.body
    );
    assert_eq!(names(&bin(&acme, &a, &a_obj, &[]).await), ["acme-gone"]);
}
