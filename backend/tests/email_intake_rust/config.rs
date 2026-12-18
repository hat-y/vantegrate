//! The Setup side: the tenant's mailbox (A1), its grant (A2, A3).

use super::*;

const SECRET_WORDS: [&str; 5] = ["secret", "password", "credential", "token", "apikey"];

fn assert_no_secret(body: &Value) {
    for key in body.as_object().expect("an object").keys() {
        let lower = key.to_lowercase();
        assert!(
            !SECRET_WORDS.iter().any(|w| lower.contains(w)),
            "no secret is stored or returned: {key}"
        );
    }
}

/// A1 (S1, S2, S8): the admin reads the mailbox (alias + ceilings), configures an own address and
/// limits, reads them back, clears the address; invalid input is refused and stores nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, EMAIL_INBOUND_ADDRESS"]
async fn a1_the_admin_configures_the_own_address_and_limits_and_reads_the_alias_and_ceilings() {
    reset_mailbox(ACME).await;
    let t = admin(ACME).await;

    let start = get(ACME, MAILBOX, &t).await.ok(200);
    assert_eq!(start["ownAddress"], Value::Null, "{start}");
    assert_eq!(start["aliasAddress"], alias_of(ACME).as_str());
    assert_eq!(start["maxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(start["maxAttachmentBytes"], CEILING_BYTES);
    assert_eq!(start["platformMaxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(start["platformMaxAttachmentBytes"], CEILING_BYTES);
    assert_no_secret(&start);

    let own = format!("{}@clientes.example.test", unique("facturas-"));
    let put = put_mailbox(ACME, &t, Some(&own), 5, 1_000_000)
        .await
        .ok(200);
    assert_eq!(put["ownAddress"], own.as_str());
    assert_eq!(put["maxAttachments"], 5);
    assert_eq!(put["maxAttachmentBytes"], 1_000_000);
    assert_eq!(put["aliasAddress"], alias_of(ACME).as_str());
    assert_no_secret(&put);
    let read = get(ACME, MAILBOX, &t).await.ok(200);
    assert_eq!(read, put, "what was saved is what is read");

    // Invalid input: 400 with the pointer, and the stored mailbox stays as it was.
    for (body, pointer) in [
        (
            json!({ "ownAddress": "no-es-un-mail", "maxAttachments": 5, "maxAttachmentBytes": 1_000_000 }),
            "/ownAddress",
        ),
        (
            json!({ "ownAddress": own, "maxAttachmentBytes": 1_000_000 }),
            "/maxAttachments",
        ),
        (
            json!({ "ownAddress": own, "maxAttachments": 5 }),
            "/maxAttachmentBytes",
        ),
    ] {
        let res = api(Method::PUT, ACME, MAILBOX, Some(&t), Some(body)).await;
        let problem = res.problem(400, "VALIDATION_ERROR");
        let pointers: Vec<&str> = problem["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["pointer"].as_str().unwrap())
            .collect();
        assert!(pointers.contains(&pointer), "{pointer} in {problem}");
        assert_eq!(get(ACME, MAILBOX, &t).await.ok(200), read, "{pointer}");
    }

    // Saving without an own address clears it: the alias stays the only way in.
    let cleared = put_mailbox(ACME, &t, None, 5, 1_000_000).await.ok(200);
    assert_eq!(cleared["ownAddress"], Value::Null);
    assert_eq!(cleared["aliasAddress"], alias_of(ACME).as_str());
    assert_eq!(get(ACME, MAILBOX, &t).await.ok(200), cleared);
    reset_mailbox(ACME).await;
}

/// A2 (S5): without `tool.email-mailbox:execute` both routes are 403 (and nothing is stored); the
/// grant alone, without `setup:manage`, is enough.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, EMAIL_INBOUND_ADDRESS"]
async fn a2_without_the_email_mailbox_grant_both_routes_are_403_and_nothing_is_stored() {
    reset_mailbox(ACME).await;
    let t = admin(ACME).await;
    let before = get(ACME, MAILBOX, &t).await.ok(200);

    let nobody = user_with(ACME, &["arconte_documents:read"]).await;
    get(ACME, MAILBOX, &nobody).await.problem(403, "FORBIDDEN");
    let own = format!("{}@clientes.example.test", unique("facturas-"));
    let put = put_mailbox(ACME, &nobody, Some(&own), 3, 2048).await;
    let problem = put.problem(403, "FORBIDDEN");
    assert_eq!(
        problem["detail"],
        "missing capability tool.email-mailbox:execute"
    );
    assert_eq!(get(ACME, MAILBOX, &t).await.ok(200), before, "unchanged");

    // No session at all: 401, not a leak of the route.
    assert_eq!(
        api(Method::GET, ACME, MAILBOX, None, None).await.status,
        401
    );

    // The grant is the whole requirement.
    let holder = user_with(ACME, &[GRANT]).await;
    assert_eq!(get(ACME, MAILBOX, &holder).await.ok(200), before);
    let saved = put_mailbox(ACME, &holder, Some(&own), 3, 2048)
        .await
        .ok(200);
    assert_eq!(saved["ownAddress"], own.as_str());
    assert_eq!(saved["maxAttachments"], 3);
    assert_eq!(get(ACME, MAILBOX, &t).await.ok(200), saved);
    reset_mailbox(ACME).await;
}

/// A3 (S5): every permission set that holds `setup:manage` already holds the grant, so the admin
/// assigns it from Permission sets with no manual step.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL"]
async fn a3_the_grant_is_seeded_in_every_permission_set_that_holds_setup_manage() {
    for host in [ACME, GLOBEX] {
        let t = admin(host).await;
        let list = get(host, "/api/v1/permission-sets", &t).await.ok(200);
        let sets = list
            .as_array()
            .or_else(|| list["permissionSets"].as_array())
            .or_else(|| list["items"].as_array())
            .unwrap_or_else(|| panic!("permission sets list: {list}"));
        let managers: Vec<&Value> = sets
            .iter()
            .filter(|s| {
                s["grants"]
                    .as_array()
                    .is_some_and(|g| g.iter().any(|g| g == "setup:manage"))
            })
            .collect();
        assert!(!managers.is_empty(), "{host}: a set with setup:manage");
        for set in managers {
            assert!(
                set["grants"].as_array().unwrap().iter().any(|g| g == GRANT),
                "{host}: set {} lacks {GRANT}",
                set["key"]
            );
        }
        // And it works for the admin that gets it through those sets.
        get(host, MAILBOX, &t).await.ok(200);
    }
}
