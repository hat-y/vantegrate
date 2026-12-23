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

fn pointers(problem: &Value) -> Vec<&str> {
    problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["pointer"].as_str().unwrap())
        .collect()
}

fn listed(list: &Value) -> &Vec<Value> {
    list["mailboxes"].as_array().expect("mailboxes")
}

/// A1 (S1, S2, S8, S13): the admin creates a mailbox (alias + ceilings read back), configures an own
/// address and limits, reads them back, clears the address and deletes it; invalid input is refused
/// and stores nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, EMAIL_INBOUND_ADDRESS"]
async fn a1_the_admin_configures_the_own_address_and_limits_and_reads_the_alias_and_ceilings() {
    reset_mailbox(ACME).await;
    let t = admin(ACME).await;
    let empty = get(ACME, MAILBOXES, &t).await.ok(200);
    assert_eq!(listed(&empty).len(), 0, "{empty}");
    assert_eq!(empty["platformMaxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(empty["platformMaxAttachmentBytes"], CEILING_BYTES);

    // Without limits the mailbox starts at the platform ceilings; the alias carries the key.
    let body = json!({ "key": KEY, "name": "Facturas de proveedores", "purpose": "arconte" });
    let start = api(Method::POST, ACME, MAILBOXES, Some(&t), Some(body))
        .await
        .ok(201);
    let id = start["id"].as_str().unwrap().to_string();
    assert!(Uuid::parse_str(&id).is_ok(), "{start}");
    assert_eq!(start["key"], KEY);
    assert_eq!(start["name"], "Facturas de proveedores");
    assert_eq!(start["purpose"], "arconte");
    assert_eq!(start["ownAddress"], Value::Null, "{start}");
    assert_eq!(start["aliasAddress"], alias_of(ACME, KEY).as_str());
    assert_eq!(start["maxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(start["maxAttachmentBytes"], CEILING_BYTES);
    assert_eq!(start["platformMaxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(start["platformMaxAttachmentBytes"], CEILING_BYTES);
    assert_no_secret(&start);
    let one = format!("{MAILBOXES}/{id}");
    assert_eq!(get(ACME, &one, &t).await.ok(200), start);
    assert_eq!(
        listed(&get(ACME, MAILBOXES, &t).await.ok(200)),
        &vec![start.clone()]
    );

    let own = format!("{}@clientes.example.test", unique("facturas-"));
    let put = put_mailbox(ACME, &t, &id, Some(&own), 5, 1_000_000)
        .await
        .ok(200);
    assert_eq!(put["id"], id.as_str());
    assert_eq!(put["key"], KEY, "the key never changes");
    assert_eq!(put["ownAddress"], own.as_str());
    assert_eq!(put["maxAttachments"], 5);
    assert_eq!(put["maxAttachmentBytes"], 1_000_000);
    assert_eq!(put["aliasAddress"], alias_of(ACME, KEY).as_str());
    assert_no_secret(&put);
    let read = get(ACME, &one, &t).await.ok(200);
    assert_eq!(read, put, "what was saved is what is read");

    // Invalid input: 400 with the pointer, and the stored mailbox stays as it was.
    let name = json!("Facturas");
    for (body, pointer) in [
        (
            json!({ "name": name, "purpose": "arconte", "ownAddress": "no-es-un-mail",
                    "maxAttachments": 5, "maxAttachmentBytes": 1_000_000 }),
            "/ownAddress",
        ),
        (
            json!({ "name": name, "purpose": "arconte", "ownAddress": own,
                    "maxAttachmentBytes": 1_000_000 }),
            "/maxAttachments",
        ),
        (
            json!({ "name": name, "purpose": "arconte", "ownAddress": own, "maxAttachments": 5 }),
            "/maxAttachmentBytes",
        ),
        (
            json!({ "name": " ", "purpose": "arconte", "ownAddress": own,
                    "maxAttachments": 5, "maxAttachmentBytes": 1_000_000 }),
            "/name",
        ),
        (
            json!({ "name": name, "purpose": "otro", "ownAddress": own,
                    "maxAttachments": 5, "maxAttachmentBytes": 1_000_000 }),
            "/purpose",
        ),
    ] {
        let res = api(Method::PUT, ACME, &one, Some(&t), Some(body)).await;
        let problem = res.problem(400, "VALIDATION_ERROR");
        assert!(
            pointers(&problem).contains(&pointer),
            "{pointer} in {problem}"
        );
        assert_eq!(get(ACME, &one, &t).await.ok(200), read, "{pointer}");
    }

    // Creating with an invalid key, name or purpose is refused and stores nothing.
    for (body, pointer) in [
        (
            json!({ "key": "Facturas", "name": "x", "purpose": "arconte" }),
            "/key",
        ),
        (
            json!({ "key": "con espacio", "name": "x", "purpose": "arconte" }),
            "/key",
        ),
        (
            json!({ "key": "a.b", "name": "x", "purpose": "arconte" }),
            "/key",
        ),
        (json!({ "name": "x", "purpose": "arconte" }), "/key"),
        (
            json!({ "key": "otra", "name": "", "purpose": "arconte" }),
            "/name",
        ),
        (
            json!({ "key": "otra", "name": "x", "purpose": "ventas" }),
            "/purpose",
        ),
    ] {
        let res = api(Method::POST, ACME, MAILBOXES, Some(&t), Some(body)).await;
        let problem = res.problem(400, "VALIDATION_ERROR");
        assert!(
            pointers(&problem).contains(&pointer),
            "{pointer} in {problem}"
        );
        assert_eq!(
            listed(&get(ACME, MAILBOXES, &t).await.ok(200)).len(),
            1,
            "{pointer}"
        );
    }

    // Saving without an own address clears it: the alias stays the only way in.
    let cleared = put_mailbox(ACME, &t, &id, None, 5, 1_000_000).await.ok(200);
    assert_eq!(cleared["ownAddress"], Value::Null);
    assert_eq!(cleared["aliasAddress"], alias_of(ACME, KEY).as_str());
    assert_eq!(get(ACME, &one, &t).await.ok(200), cleared);

    // Deleting removes it; it is then a 404 for every verb.
    let gone = api(Method::DELETE, ACME, &one, Some(&t), None).await;
    assert_eq!(gone.status.as_u16(), 204);
    get(ACME, &one, &t)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    api(Method::DELETE, ACME, &one, Some(&t), None)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    assert_eq!(listed(&get(ACME, MAILBOXES, &t).await.ok(200)).len(), 0);
    reset_mailbox(ACME).await;
}

/// A2 (S5): without `tool.email-mailbox:execute` every route is 403 (and nothing is stored); the
/// grant alone, without `setup:manage`, is enough.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, EMAIL_INBOUND_ADDRESS"]
async fn a2_without_the_email_mailbox_grant_both_routes_are_403_and_nothing_is_stored() {
    reset_mailbox(ACME).await;
    let t = admin(ACME).await;
    let mb = register_mailbox(ACME, KEY).await;
    let one = format!("{MAILBOXES}/{}", mb.id);
    let before = get(ACME, MAILBOXES, &t).await.ok(200);

    let nobody = user_with(ACME, &["arconte_documents:read"]).await;
    get(ACME, MAILBOXES, &nobody)
        .await
        .problem(403, "FORBIDDEN");
    get(ACME, &one, &nobody).await.problem(403, "FORBIDDEN");
    get(ACME, &format!("{one}/messages"), &nobody)
        .await
        .problem(403, "FORBIDDEN");
    let created = create_mailbox(ACME, &nobody, "compras", None, 3, 2048).await;
    let problem = created.problem(403, "FORBIDDEN");
    assert_eq!(
        problem["detail"],
        "missing capability tool.email-mailbox:execute"
    );
    let own = format!("{}@clientes.example.test", unique("facturas-"));
    put_mailbox(ACME, &nobody, &mb.id, Some(&own), 3, 2048)
        .await
        .problem(403, "FORBIDDEN");
    api(Method::DELETE, ACME, &one, Some(&nobody), None)
        .await
        .problem(403, "FORBIDDEN");
    assert_eq!(get(ACME, MAILBOXES, &t).await.ok(200), before, "unchanged");

    // No session at all: 401, not a leak of the route.
    assert_eq!(
        api(Method::GET, ACME, MAILBOXES, None, None).await.status,
        401
    );
    assert_eq!(
        api(Method::GET, ACME, &format!("{one}/messages"), None, None)
            .await
            .status,
        401
    );

    // The grant is the whole requirement.
    let holder = user_with(ACME, &[GRANT]).await;
    assert_eq!(get(ACME, MAILBOXES, &holder).await.ok(200), before);
    let saved = put_mailbox(ACME, &holder, &mb.id, Some(&own), 3, 2048)
        .await
        .ok(200);
    assert_eq!(saved["ownAddress"], own.as_str());
    assert_eq!(saved["maxAttachments"], 3);
    assert_eq!(get(ACME, &one, &t).await.ok(200), saved);
    let second = create_mailbox(ACME, &holder, "compras", None, 3, 2048)
        .await
        .ok(201);
    assert_eq!(second["key"], "compras");
    assert_eq!(
        get(ACME, &format!("{one}/messages"), &holder).await.ok(200)["messages"],
        json!([])
    );
    reset_mailbox(ACME).await;
}

/// A3 (S5): every seeded permission set that holds `setup:manage` already holds the grant, so the admin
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
            // The seeded ones: other suites on this database create their own `setup:manage` sets.
            .filter(|s| s["managedByRepo"] == true)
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
        get(host, MAILBOXES, &t).await.ok(200);
    }
}
