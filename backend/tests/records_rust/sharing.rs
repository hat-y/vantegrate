//! Manual shares and sharing rules (T9d, ADR-0001 D30, TS routes 19-26): lifecycle and codes, who
//! may share, share/rule levels on every write route, role targets, criteria injection attempts,
//! tenant isolation and malformed input (4xx, never 500).

use super::visibility::{ALL, actor, set_owd};
use super::*;

pub(crate) fn tier_field() -> Value {
    json!({ "apiName": "Tier", "label": "Tier", "kind": "text" })
}

fn shares(obj: &Value, id: &str) -> String {
    format!("{}/{id}/shares", records(obj))
}

pub(crate) fn rules(obj: &Value) -> String {
    format!("/api/v1/objects/{}/sharing-rules", stored(obj))
}

async fn share(host: &str, t: &str, obj: &Value, id: &str, user: Uuid, level: &str) -> Res {
    let body = json!({ "userId": user.to_string(), "accessLevel": level });
    call(Method::POST, host, &shares(obj, id), Some(t), Some(body)).await
}

pub(crate) fn criteria(value: Value) -> Value {
    json!([{ "field": "Tier", "op": "eq", "value": value }])
}

pub(crate) async fn rule(host: &str, admin: &str, obj: &Value, body: Value) -> Res {
    call(Method::POST, host, &rules(obj), Some(admin), Some(body)).await
}

pub(crate) fn rule_body(value: Value, kind: &str, target: &str, level: &str) -> Value {
    json!({ "name": "R", "criteria": criteria(value), "sharedWithType": kind,
            "sharedWithId": target, "accessLevel": level })
}

pub(crate) fn rule_id(res: &Res) -> String {
    res.assert_status(201);
    res.body["rule"]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_share_grants_read_or_edit_and_revoking_it_takes_it_back() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (reader, reader_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let (editor, editor_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let id = id_of(&create(&host, &owner, &obj, json!({ "Name": "S" })).await);

    let made = share(&host, &owner, &obj, &id, reader_id, "read").await;
    made.assert_status(201);
    let s = &made.body["share"];
    assert_eq!(s["recordId"], id);
    assert_eq!(s["userId"], reader_id.to_string());
    assert_eq!(s["accessLevel"], "read");
    assert_eq!(s["sharedBy"], sub(&owner).to_string());
    assert!(s["id"].is_string() && s["sharedAt"].as_str().unwrap().contains('T'));
    share(&host, &owner, &obj, &id, editor_id, "edit")
        .await
        .assert_status(201);
    share(&host, &owner, &obj, &id, reader_id, "edit")
        .await
        .assert_problem(409, "SHARE_ALREADY_EXISTS");

    // read share: reads, cannot write (404: not visible for writing).
    get(&host, &reader, &obj, &id).await.assert_status(200);
    patch(&host, &reader, &obj, &id, json!({ "Name": "X" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    action(&host, &reader, &obj, &id, "delete")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // edit share: reads and writes (the capability is still needed, checked first).
    patch(&host, &editor, &obj, &id, json!({ "Name": "Y" }))
        .await
        .assert_status(200);
    let listed = call(Method::GET, &host, &shares(&obj, &id), Some(&owner), None).await;
    listed.assert_status(200);
    let rows = listed.body["shares"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "{}", listed.body);
    assert!(rows.iter().all(|r| r["user"]["displayName"] == "Vis user"));
    assert!(
        rows.iter()
            .all(|r| r["user"]["username"].as_str().unwrap().contains('@'))
    );

    let gone = format!("{}/{reader_id}", shares(&obj, &id));
    call(Method::DELETE, &host, &gone, Some(&owner), None)
        .await
        .assert_status(204);
    call(Method::DELETE, &host, &gone, Some(&owner), None)
        .await
        .assert_problem(404, "SHARE_NOT_FOUND");
    get(&host, &reader, &obj, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // A share without the object capability gives nothing: capability first.
    let (nocap, nocap_id) = actor(&host, &admin, &obj, None, &[]).await;
    share(&host, &owner, &obj, &id, nocap_id, "edit")
        .await
        .assert_status(201);
    get(&host, &nocap, &obj, &id)
        .await
        .assert_problem(403, "FORBIDDEN");
    // The share outlives a soft delete (restore brings the access back); on a deleted record the
    // share routes answer 404.
    action(&host, &owner, &obj, &id, "delete")
        .await
        .assert_status(204);
    call(Method::GET, &host, &shares(&obj, &id), Some(&owner), None)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    action(&host, &owner, &obj, &id, "restore")
        .await
        .assert_status(204);
    get(&host, &editor, &obj, &id).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_the_owner_modify_all_or_setup_manage_may_share() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    set_owd(&host, &admin, &obj, "public_read").await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (reader, reader_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let (boss_all, _) = actor(&host, &admin, &obj, None, &["read", "modify_all"]).await;
    let (target, target_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let id = id_of(&create(&host, &owner, &obj, json!({ "Name": "S" })).await);
    let path = shares(&obj, &id);
    let one = json!({ "userId": target_id.to_string(), "accessLevel": "read" });

    // Sees the record (public read) but does not own it: 403 on all three routes.
    for (method, p, body) in [
        (Method::POST, path.clone(), Some(one.clone())),
        (Method::GET, path.clone(), None),
        (Method::DELETE, format!("{path}/{target_id}"), None),
    ] {
        let res = call(method, &host, &p, Some(&reader), body).await;
        res.assert_problem(403, "FORBIDDEN");
    }
    // The admin holds no object capability at all and still may share and list (TS: admin).
    let res = call(Method::POST, &host, &path, Some(&admin), Some(one.clone())).await;
    res.assert_status(201);
    call(Method::GET, &host, &path, Some(&boss_all), None)
        .await
        .assert_status(200);
    call(
        Method::DELETE,
        &host,
        &format!("{path}/{target_id}"),
        Some(&boss_all),
        None,
    )
    .await
    .assert_status(204);
    // Private object: a stranger cannot even tell the record exists.
    set_owd(&host, &admin, &obj, "private").await;
    let res = call(Method::GET, &host, &path, Some(&reader), None).await;
    res.assert_problem(404, "RECORD_NOT_FOUND");
    share(&host, &reader, &obj, &id, reader_id, "read")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // Sharing needs the object capability for non-admins, and 401 without a session.
    let (nocap, _) = actor(&host, &admin, &obj, None, &[]).await;
    let res = call(Method::GET, &host, &path, Some(&nocap), None).await;
    res.assert_problem(403, "FORBIDDEN");
    call(Method::GET, &host, &path, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    let _ = target;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn share_input_is_validated_without_ever_failing_with_5xx() {
    let host = host("acme");
    let admin = admin(&host).await;
    let globex = self::host("globex");
    let globex_admin = super::admin(&globex).await;
    let obj = object(&host, &admin, &[]).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let foreign = sub(&globex_admin);
    let id = id_of(&create(&host, &owner, &obj, json!({ "Name": "S" })).await);
    let path = shares(&obj, &id);
    let me = sub(&owner).to_string();

    share(&host, &owner, &obj, &id, Uuid::now_v7(), "read")
        .await
        .assert_problem(400, "UNKNOWN_TARGET");
    // A user of another tenant does not exist here.
    share(&host, &owner, &obj, &id, foreign, "read")
        .await
        .assert_problem(400, "UNKNOWN_TARGET");
    let bad = [
        json!({}),
        json!({ "userId": me }),
        json!({ "accessLevel": "read" }),
        json!({ "userId": me, "accessLevel": "write" }),
        json!({ "userId": me, "accessLevel": "READ" }),
        json!({ "userId": "nope", "accessLevel": "read" }),
        json!({ "userId": 7, "accessLevel": "read" }),
        json!({ "userId": me, "accessLevel": "read", "extra": 1 }),
        json!({ "userId": format!("{me}\u{0}"), "accessLevel": "read" }),
        json!([1]),
        json!("x"),
        json!(null),
    ];
    for body in bad {
        let res = call(Method::POST, &host, &path, Some(&owner), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    // Unknown/malformed record ids and object names: 404, never 5xx.
    let missing = share(
        &host,
        &owner,
        &obj,
        &Uuid::now_v7().to_string(),
        foreign,
        "read",
    )
    .await;
    missing.assert_problem(404, "RECORD_NOT_FOUND");
    for raw in ["x", "%00", "1".repeat(300).as_str(), "ñ"] {
        let p = format!("{}/{raw}/shares", records(&obj));
        let res = call(Method::GET, &host, &p, Some(&owner), None).await;
        res.assert_problem(404, "RECORD_NOT_FOUND");
    }
    let p = format!("/api/v1/objects/Nope__c/records/{id}/shares");
    let res = call(Method::GET, &host, &p, Some(&owner), None).await;
    res.assert_problem(404, "OBJECT_NOT_FOUND");
    let p = format!("{path}/not-a-uuid");
    let res = call(Method::DELETE, &host, &p, Some(&owner), None).await;
    res.assert_problem(404, "SHARE_NOT_FOUND");
    // The record of another tenant is not there either.
    let theirs = format!("/api/v1/objects/Customer/records/{id}/shares");
    let res = call(Method::GET, &globex, &theirs, Some(&globex_admin), None).await;
    assert!(res.status.as_u16() == 404, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn parallel_shares_of_one_user_yield_one_winner() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (_, target) = actor(&host, &admin, &obj, None, &ALL).await;
    let id = id_of(&create(&host, &owner, &obj, json!({ "Name": "S" })).await);
    let (a, b, c, d) = tokio::join!(
        share(&host, &owner, &obj, &id, target, "read"),
        share(&host, &owner, &obj, &id, target, "read"),
        share(&host, &owner, &obj, &id, target, "edit"),
        share(&host, &owner, &obj, &id, target, "read"),
    );
    let results = [a, b, c, d];
    let created = results.iter().filter(|r| r.status == 201).count();
    assert_eq!(
        created,
        1,
        "{:?}",
        results.iter().map(|r| r.status).collect::<Vec<_>>()
    );
    for r in results.iter().filter(|r| r.status != 201) {
        r.assert_problem(409, "SHARE_ALREADY_EXISTS");
    }
}
