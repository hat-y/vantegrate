//! Publishing reading rules to Arconte (L10a, S66-S71): `POST /admin/lab/publications`, what it
//! refuses, going back, what Arconte reads with and what the Laboratory compares against.

use std::time::Duration;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::instructions::{INSTRUCTIONS, mark, put, rules_of_today, version};
use super::stub;
use super::support::*;

const PUBLICATIONS: &str = "/api/v1/admin/lab/publications";
const PUBLISH: &str = "tool.agent-lab-publish:execute";
const ARCONTE: &str = "/api/v1/arconte/documents";

/// A company whose person may also publish.
async fn company() -> Company {
    let mut company = Company::new().await;
    company.token = company.user(&[LAB, RUN, SET, PUBLISH]).await;
    company
}

/// The case every winning test of a company reads.
async fn reserved(company: &Company, number: u32) -> Case {
    let case = company.case(number).await;
    company.reserve(&[&case]).await;
    case
}

async fn run_test(company: &Company, body: Value) -> String {
    let out = company.post(TESTS, body).await;
    let id = out.ok(201)["id"].as_str().unwrap().to_string();
    company.ended(&id).await;
    id
}

fn body_of(version: &str) -> Value {
    json!({ "instructionsId": version, "group": "reserved", "maxCostCents": 500 })
}

/// What one case cannot say: that the test found the version better.
async fn force(company: &Company, test: &str, set: &str) {
    sqlx::query(&format!("UPDATE lab_tests SET {set} WHERE id = $1::uuid"))
        .bind(test)
        .execute(&company.pool)
        .await
        .unwrap();
}

/// A version and an ended test of it that says «Conviene».
async fn winner(company: &Company, name: &str, rules: &str) -> (String, String) {
    let id = version(company, name, rules).await;
    let test = run_test(company, body_of(&id)).await;
    force(company, &test, "verdict = 'better'").await;
    (id, test)
}

async fn publish(company: &Company, body: Value) -> Res {
    company.post(PUBLICATIONS, body).await
}

async fn in_force(company: &Company) -> Value {
    company.get(INSTRUCTIONS).await.ok(200)["current"].clone()
}

async fn published(company: &Company) -> i64 {
    company
        .count("SELECT count(*) FROM lab_publications WHERE tenant_id = $1")
        .await
}

async fn blocked_by(company: &Company, test: &str) -> Value {
    company.test(test).await["publish"].clone()
}

/// S67, S68: the whole way, with a verdict the engine gave.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_version_that_won_its_test_is_published_and_is_what_is_in_use() {
    let company = company().await;
    let originals = rules_of_today(&company).await;
    let before = in_force(&company).await;
    assert_eq!(
        (&before["originals"], &before["rules"]),
        (&json!(true), &before["originalRules"])
    );
    assert_eq!(
        (&before["publicationId"], &before["since"]),
        (&Value::Null, &Value::Null)
    );

    // The originals misread the total of these: the stand-in reads 1300 with the words.
    let mut cases = Vec::new();
    for number in 0..30 {
        let case = company
            .case_with(100 + number, false, &[("totalAmount", "1300")])
            .await;
        cases.push(case);
    }
    company.reserve(&cases.iter().collect::<Vec<_>>()).await;
    let rules = "- STUB-READ-BADTOTAL";
    let id = version(&company, "Gana", rules).await;
    let test = run_test(&company, body_of(&id)).await;
    let detail = company.test(&test).await;
    assert_eq!(detail["summary"]["verdict"], "better", "{detail}");
    assert_eq!(
        detail["publish"],
        json!({ "canPublish": true, "reason": null })
    );

    let out = publish(&company, json!({ "testId": test })).await;
    let out = out.ok(201);
    assert_eq!(
        (&out["originals"], &out["name"], &out["rules"]),
        (&json!(false), &json!("Gana"), &json!(rules))
    );
    assert_eq!(
        (&out["instructionsId"], &out["originalRules"]),
        (&json!(id), &json!(originals))
    );
    assert_eq!(out["editedSince"], false);
    assert_eq!(out["publishedBy"], "Lab");
    assert!(out["since"].is_string() && out["publicationId"].is_string());
    assert_eq!(&in_force(&company).await, out);
    assert_eq!(
        blocked_by(&company, &test).await,
        json!({ "canPublish": false, "reason": "in-use" })
    );
    let version = company.get(&format!("{INSTRUCTIONS}/{id}")).await;
    let version = version.ok(200);
    assert_eq!(version["inUse"], true);
    assert_eq!(&version["current"], out);
    assert_eq!(version["published"]["publicationId"], out["publicationId"]);
    assert_eq!(version["published"]["rules"], rules);

    // Asking for it again changes nothing.
    let again = publish(&company, json!({ "testId": test })).await;
    assert_eq!(again.ok(200), out);
    assert_eq!(published(&company).await, 1);

    let audit: Vec<(String, String)> = sqlx::query_as(
        "SELECT action, after::text FROM setup_audit_trail \
         WHERE tenant_id = $1 AND target_type = 'publication'",
    )
    .bind(company.id)
    .fetch_all(&company.pool)
    .await
    .unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].0, "publish");
    let after: Value = serde_json::from_str(&audit[0].1).unwrap();
    assert_eq!(after, json!({ "name": "Gana", "testId": test }));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_request_names_exactly_one_thing_that_exists_in_the_company() {
    let company = company().await;
    let other = self::company().await;
    reserved(&other, 201).await;
    let (_, theirs) = winner(&other, "Ajena", "- suya").await;
    let out = publish(&other, json!({ "testId": theirs })).await;
    let publication = out.ok(201)["publicationId"].as_str().unwrap().to_string();

    let id = Uuid::now_v7().to_string();
    for body in [
        json!({}),
        json!({ "originals": false }),
        json!({ "testId": id, "originals": true }),
        json!({ "publicationId": id, "originals": true }),
        json!({ "testId": id, "publicationId": id }),
    ] {
        publish(&company, body)
            .await
            .refused(422, "VALIDATION_ERROR");
    }
    for body in [
        json!({ "testId": theirs }),
        json!({ "testId": id }),
        json!({ "testId": "nope" }),
        json!({ "publicationId": publication }),
        json!({ "publicationId": id }),
    ] {
        publish(&company, body).await.refused(404, "NOT_FOUND");
    }
    assert_eq!(published(&company).await, 0);
    assert_eq!(in_force(&company).await["originals"], true);
}

/// S67: each condition, said the same by the detail of the test and by the POST.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_that_does_not_allow_publishing_says_why_and_nothing_is_published() {
    let company = company().await;
    let case = reserved(&company, 202).await;
    let improve = company
        .case_with(
            203,
            false,
            &[("supplierTaxId", "30712345922"), ("supplierName", "Otra")],
        )
        .await;
    company
        .post(
            &format!("{CASES}/group"),
            json!({ "ids": [improve.id], "group": "improve" }),
        )
        .await
        .ok(200);
    let (id, test) = winner(&company, "A", "- a").await;
    let model = company.model("read/good").await;
    let of_models = run_test(
        &company,
        json!({ "models": [model], "group": "reserved", "maxCostCents": 500 }),
    )
    .await;
    let mut chosen = body_of(&id);
    chosen.as_object_mut().unwrap().remove("group");
    chosen["caseIds"] = json!([case.id]);
    let chosen = run_test(&company, chosen).await;
    let mut of_improve = body_of(&id);
    of_improve["group"] = json!("improve");
    let of_improve = run_test(&company, of_improve).await;
    let failed = run_test(&company, body_of(&id)).await;
    force(&company, &failed, "picked = 'failed', from_test = id").await;

    let refuse = async |test: &str, reason: &str, code: &str| {
        assert_eq!(
            blocked_by(&company, test).await,
            json!({ "canPublish": false, "reason": reason }),
            "{code}"
        );
        let out = publish(&company, json!({ "testId": test })).await;
        let body = out.refused(409, code);
        assert!(body["detail"].as_str().unwrap().len() > 20, "{body}");
        assert_eq!(published(&company).await, 0, "{code}");
    };
    refuse(&of_models, "models-test", "LAB_PUBLISH_MODELS_TEST").await;
    for test in [&chosen, &of_improve, &failed] {
        force(&company, test, "verdict = 'better'").await;
        refuse(test, "not-reserved", "LAB_PUBLISH_NOT_RESERVED").await;
    }
    for verdict in ["worse", "no-difference", "undecided"] {
        force(&company, &test, &format!("verdict = '{verdict}'")).await;
        refuse(&test, "not-better", "LAB_PUBLISH_NOT_BETTER").await;
    }
    force(&company, &test, "verdict = 'better'").await;
    for status in ["stopped", "cap-reached"] {
        force(&company, &test, &format!("status = '{status}'")).await;
        refuse(&test, "not-finished", "LAB_PUBLISH_NOT_FINISHED").await;
    }
    force(&company, &test, "status = 'finished'").await;
    // One still reading: the stand-in holds its answers.
    let used = "UPDATE arconte_settings SET reading_models = ARRAY[$2] WHERE tenant_id = $1";
    let reading_with = async |model: &str| {
        sqlx::query(used)
            .bind(company.id)
            .bind(model)
            .execute(&company.pool)
            .await
            .unwrap();
    };
    stub::release(false);
    reading_with("hold/good").await;
    let out = company.post(TESTS, body_of(&id)).await;
    let running = out.ok(201)["id"].as_str().unwrap().to_string();
    refuse(&running, "not-finished", "LAB_PUBLISH_NOT_FINISHED").await;
    stub::release(true);
    company.ended(&running).await;

    // What it was compared with is no longer what is in use.
    reading_with("read/low").await;
    refuse(&test, "model-changed", "LAB_PUBLISH_MODEL_CHANGED").await;
    reading_with("read/good").await;
    force(&company, &test, "current_rules = 'otras'").await;
    refuse(&test, "rules-changed", "LAB_PUBLISH_RULES_CHANGED").await;
    let originals = rules_of_today(&company).await;
    sqlx::query("UPDATE lab_tests SET current_rules = $2 WHERE id = $1::uuid")
        .bind(&test)
        .bind(originals)
        .execute(&company.pool)
        .await
        .unwrap();

    put(
        &company,
        &id,
        json!({ "name": "A", "rules": "- a2", "revision": 0 }),
    )
    .await
    .ok(200);
    refuse(&test, "version-changed", "LAB_PUBLISH_VERSION_CHANGED").await;
    mark(&company, &id, "delete").await.ok(200);
    refuse(&test, "version-deleted", "LAB_PUBLISH_VERSION_DELETED").await;
}

/// S67: two at once never leave two in use.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn two_publications_at_once_leave_one_in_use() {
    let company = company().await;
    reserved(&company, 204).await;
    let (_, one) = winner(&company, "Uno", "- uno").await;
    let (_, two) = winner(&company, "Dos", "- dos").await;
    let (a, b) = tokio::join!(
        publish(&company, json!({ "testId": one })),
        publish(&company, json!({ "testId": two }))
    );
    let (won, lost) = match a.status {
        StatusCode::CREATED => (a, b),
        _ => (b, a),
    };
    let won = won.ok(201)["rules"].clone();
    lost.refused(409, "LAB_PUBLISH_RULES_CHANGED");
    assert_eq!(published(&company).await, 1);
    assert_eq!(in_force(&company).await["rules"], won);

    publish(&company, json!({ "originals": true }))
        .await
        .ok(201);
    let body = json!({ "testId": one });
    let (a, b) = tokio::join!(
        publish(&company, body.clone()),
        publish(&company, body.clone())
    );
    let mut statuses = [a.status.as_u16(), b.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 201], "{} {}", a.body, b.body);
    assert_eq!(published(&company).await, 3);
}

/// S68, S69: a copy that editing does not move, that cannot be deleted, and the way back.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn what_was_published_stays_as_it_was_and_one_goes_back_to_it_or_to_the_originals() {
    let company = company().await;
    reserved(&company, 205).await;
    let originals = rules_of_today(&company).await;
    // Going to the originals with nothing published changes nothing.
    let out = publish(&company, json!({ "originals": true })).await;
    assert_eq!(out.ok(200)["originals"], true);
    assert_eq!(published(&company).await, 0);

    let (first, test) = winner(&company, "Primera", "- uno").await;
    let out = publish(&company, json!({ "testId": test })).await;
    let one = out.ok(201)["publicationId"].as_str().unwrap().to_string();

    put(
        &company,
        &first,
        json!({ "name": "Primera", "rules": "- uno editado", "revision": 0 }),
    )
    .await
    .ok(200);
    let current = in_force(&company).await;
    assert_eq!(
        (&current["rules"], &current["editedSince"]),
        (&json!("- uno"), &json!(true))
    );
    let shown = company.get(&format!("{INSTRUCTIONS}/{first}")).await;
    assert_eq!(shown.ok(200)["published"]["editedSince"], true);
    mark(&company, &first, "delete")
        .await
        .refused(409, "LAB_INSTRUCTIONS_IN_USE");
    let live = "SELECT count(*) FROM lab_instructions WHERE tenant_id = $1 AND deleted_at IS NULL";
    assert_eq!(company.count(live).await, 1);

    let out = publish(&company, json!({ "originals": true })).await;
    let out = out.ok(201);
    assert_eq!(
        (&out["originals"], &out["rules"], &out["name"]),
        (&json!(true), &json!(originals), &Value::Null)
    );
    assert_eq!(out["publishedBy"], "Lab");
    assert!(out["since"].is_string() && out["publicationId"].is_string());
    let again = publish(&company, json!({ "originals": true })).await;
    assert_eq!(again.ok(200), out);
    // Not in use any more, it can go; the publication is still there to go back to.
    mark(&company, &first, "delete").await.ok(200);

    let back = publish(&company, json!({ "publicationId": one })).await;
    let back = back.ok(201);
    assert_eq!(
        (&back["originals"], &back["rules"], &back["name"]),
        (&json!(false), &json!("- uno"), &json!("Primera"))
    );
    assert_ne!(back["publicationId"], json!(one));
    let again = publish(&company, json!({ "publicationId": one })).await;
    assert_eq!(again.ok(200), back);
    assert_eq!(published(&company).await, 3);

    let rows: Vec<(i32, Option<String>, bool)> = sqlx::query_as(
        "SELECT number, rules, test_id IS NOT NULL FROM lab_publications \
         WHERE tenant_id = $1 ORDER BY number",
    )
    .bind(company.id)
    .fetch_all(&company.pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (1, Some("- uno".to_string()), true),
            (2, None, false),
            (3, Some("- uno".to_string()), false)
        ]
    );
}

/// S70, S7.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn publishing_asks_its_own_grant_also_at_the_moment_of_writing() {
    let company = company().await;
    reserved(&company, 206).await;
    let (_, test) = winner(&company, "A", "- a").await;
    for grants in [&[LAB, RUN, SET][..], &[PUBLISH][..]] {
        let token = company.user(grants).await;
        let body = json!({ "testId": test });
        company
            .call(Method::POST, PUBLICATIONS, Some(&token), Some(body))
            .await
            .refused(403, "FORBIDDEN");
    }
    // Without the grant one still sees what is in use.
    let viewer = company.user(&[LAB]).await;
    let out = company
        .call(Method::GET, INSTRUCTIONS, Some(&viewer), None)
        .await;
    assert_eq!(out.ok(200)["current"]["originals"], true);
    // It asks `tool.agent-lab:execute` too and nothing else.
    let publisher = company.user(&[LAB, PUBLISH]).await;

    // Held at the company's turn, so the grant goes between the gate and the write.
    let mut held = company.pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('lab-cases:' || $1::text, 0))")
        .bind(company.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let request = company.call(
        Method::POST,
        PUBLICATIONS,
        Some(&publisher),
        Some(json!({ "testId": test })),
    );
    let revoke = async {
        for _ in 0..300 {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks l JOIN pg_database d ON d.oid = l.database \
                 WHERE d.datname = current_database() AND l.locktype = 'advisory' \
                   AND NOT l.granted",
            )
            .fetch_one(&company.pool)
            .await
            .unwrap();
            if waiting > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        sqlx::query(
            "DELETE FROM permission_set_grants WHERE tenant_id = $1 \
             AND resource_key = 'agent-lab-publish'",
        )
        .bind(company.id)
        .execute(&company.pool)
        .await
        .unwrap();
        held.rollback().await.unwrap();
    };
    let (out, ()) = tokio::join!(request, revoke);
    out.refused(403, "FORBIDDEN");
    assert_eq!(published(&company).await, 0);
}

fn prompts(file: &[u8]) -> Vec<String> {
    stub::requests_for(file)
        .iter()
        .map(|r| r["prompt"].as_str().unwrap().to_string())
        .collect()
}

/// The format the code puts in front of any rules.
fn format_of(prompt: &str) -> String {
    let at = prompt.find("\nReglas:\n").unwrap() + "\nReglas:\n".len();
    prompt[..at].to_string()
}

/// S71: a new version, «Probar», a case to review, a test of instructions and one of models.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_whole_laboratory_compares_against_what_is_in_use() {
    let company = company().await;
    let case = reserved(&company, 207).await;
    let (_, test) = winner(&company, "En uso", "- en uso").await;
    publish(&company, json!({ "testId": test })).await.ok(201);

    let out = company.post(INSTRUCTIONS, json!({ "name": "Nueva" })).await;
    assert_eq!(out.ok(201)["rules"], "- en uso");

    let file = vantegrate_core_qr::test_util::pdf(&format!("probar {}", Uuid::now_v7()), &[]);
    let base64 = base64::engine::general_purpose::STANDARD.encode(&file);
    let body = json!({ "base64": base64, "rules": "- en pantalla", "compare": true });
    company
        .post("/api/v1/admin/lab/arconte/read", body)
        .await
        .ok(200);
    let model = company.model("read/good").await;
    let body = json!({ "base64": base64, "model": model, "compare": true });
    company
        .post("/api/v1/admin/lab/arconte/read", body)
        .await
        .ok(200);
    let sent = prompts(&file);
    let format = format_of(&sent[0]);
    let in_use = format!("{format}- en uso");
    assert_eq!(sent.len(), 4, "{sent:#?}");
    assert_eq!(sent.iter().filter(|p| **p == in_use).count(), 3);
    assert!(sent.contains(&format!("{format}- en pantalla")));

    let review = vantegrate_core_qr::test_util::pdf(&format!("revisar {}", Uuid::now_v7()), &[]);
    let body = json!({ "base64": base64::engine::general_purpose::STANDARD.encode(&review),
        "fileName": "a.pdf" });
    company.post(REVIEWS, body).await.ok(201);
    asked(
        &Case {
            id: String::new(),
            file: review.clone(),
        },
        1,
    )
    .await;
    assert_eq!(prompts(&review), std::slice::from_ref(&in_use));

    // A test of instructions: what is in use against the version.
    let before = prompts(&case.file).len();
    let id = version(&company, "Candidata", "- candidata").await;
    let tried = run_test(&company, body_of(&id)).await;
    assert_eq!(
        company.test(&tried).await["instructionsRules"],
        json!({ "tried": "- candidata", "current": "- en uso" })
    );
    let sent = prompts(&case.file)[before..].to_vec();
    assert_eq!(sent.iter().filter(|p| **p == in_use).count(), 3);
    assert_eq!(sent.len(), 6);

    // A test of models copies them too, and its sides read with that copy.
    let before = prompts(&case.file).len();
    let of_models = run_test(
        &company,
        json!({ "models": [model], "group": "reserved", "maxCostCents": 500 }),
    )
    .await;
    let sent = prompts(&case.file)[before..].to_vec();
    assert_eq!(sent, vec![in_use; 6]);
    assert_eq!(
        company.test(&of_models).await["instructionsRules"],
        Value::Null
    );
    let copy: Option<String> =
        sqlx::query_scalar("SELECT current_rules FROM lab_tests WHERE id = $1::uuid")
            .bind(&of_models)
            .fetch_one(&company.pool)
            .await
            .unwrap();
    assert_eq!(copy.as_deref(), Some("- en uso"));
}

async fn upload(company: &Company, token: &str, marker: &str) -> (String, Vec<u8>) {
    let file = vantegrate_core_qr::test_util::pdf(&format!("{marker} {}", Uuid::now_v7()), &[]);
    let boundary = "publicationboundary";
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"f.pdf\"\r\n\
         Content-Type: application/pdf\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&file);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let res = reqwest::Client::new()
        .post(format!(
            "{}{ARCONTE}/upload",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", &company.host)
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .bearer_auth(token)
        .body(body)
        .send()
        .await
        .unwrap();
    let out: Value = res.json().await.unwrap();
    let id = out["files"][0]["documentId"].as_str().expect("accepted");
    (id.to_string(), file)
}

async fn read_done(company: &Company, document: &str) {
    for _ in 0..300 {
        let status: String =
            sqlx::query_scalar("SELECT status FROM arconte_documents WHERE id = $1::uuid")
                .bind(document)
                .fetch_one(&company.pool)
                .await
                .unwrap();
        if status != "processing" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never read");
}

async fn versions_of(company: &Company, document: &str) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT kind, prompt_version FROM arconte_readings WHERE document_id = $1::uuid \
         ORDER BY created_at, id",
    )
    .bind(document)
    .fetch_all(&company.pool)
    .await
    .unwrap()
}

fn hash(prompt: &str) -> String {
    format!("{:x}", Sha256::digest(prompt))[..16].to_string()
}

/// A person who uploads and re-reads documents of Arconte.
async fn clerk(company: &Company) -> String {
    let token = company.user(&["tool.arconte_reprocess:execute"]).await;
    let sets = "SELECT id FROM permission_sets WHERE tenant_id = $1 AND id IN \
        (SELECT permission_set_id FROM permission_set_grants WHERE resource_key = 'arconte_reprocess')";
    let set: Uuid = sqlx::query_scalar(sets)
        .bind(company.id)
        .fetch_one(&company.pool)
        .await
        .unwrap();
    // «Releer» writes every field, so it asks to edit each one.
    let fields = vantegrate_core_types::arconte_documents::FIELD_KEYS
        .map(|field| ("field", format!("arconte_documents.{field}"), 5));
    let screen = [
        ("app", "arconte".to_string(), 128),
        ("object", "arconte_documents".to_string(), 5),
    ];
    for (kind, key, mask) in screen.into_iter().chain(fields) {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
             resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(company.id)
        .bind(set)
        .bind(kind)
        .bind(key)
        .bind(mask)
        .execute(&company.pool)
        .await
        .unwrap();
    }
    token
}

/// S66: the first reading, the second one and «Releer», only in the company that published.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn arconte_reads_with_the_published_rules_only_in_that_company() {
    let company = company().await;
    let other = self::company().await;
    // Doubtful readings: the control model reads them again.
    for c in [&company, &other] {
        sqlx::query(
            "UPDATE arconte_settings SET reading_models = ARRAY['read/low'], \
             control_model = 'ctrl/agree' WHERE tenant_id = $1",
        )
        .bind(c.id)
        .execute(&c.pool)
        .await
        .unwrap();
    }
    reserved(&company, 208).await;
    let (clerk_here, clerk_there) = (clerk(&company).await, clerk(&other).await);

    let (before, file_before) = upload(&company, &clerk_here, "antes").await;
    read_done(&company, &before).await;
    let original = prompts(&file_before)[0].clone();
    assert_eq!(hash(&original), "5eac428cbfb586b1");
    assert!(prompts(&file_before)[1].starts_with(&format!("{original}\n\n")));
    let today = vec![
        ("first".to_string(), "5eac428cbfb586b1".to_string()),
        ("control".to_string(), "5eac428cbfb586b1".to_string()),
    ];
    assert_eq!(versions_of(&company, &before).await, today);

    let (_, test) = winner(&company, "Publicada", "- publicada").await;
    publish(&company, json!({ "testId": test })).await.ok(201);
    let published = format!("{}- publicada", format_of(&original));
    let new = ("first".to_string(), hash(&published));
    let control = ("control".to_string(), hash(&published));

    let (after, file) = upload(&company, &clerk_here, "despues").await;
    read_done(&company, &after).await;
    let sent = prompts(&file);
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0], published);
    assert!(
        sent[1].starts_with(&format!("{published}\n\n")),
        "{}",
        sent[1]
    );
    assert_eq!(
        versions_of(&company, &after).await,
        [new.clone(), control.clone()]
    );
    // What was read before did not move; reading it again uses the published ones.
    assert_eq!(versions_of(&company, &before).await, today);
    let path = format!("{ARCONTE}/{before}/reprocess");
    company
        .call(Method::POST, &path, Some(&clerk_here), None)
        .await
        .ok(200);
    read_done(&company, &before).await;
    let sent = prompts(&file_before);
    assert_eq!(sent.len(), 4);
    assert_eq!(sent[2], published);
    assert!(sent[3].starts_with(&format!("{published}\n\n")));

    let (theirs, file) = upload(&other, &clerk_there, "otra").await;
    read_done(&other, &theirs).await;
    assert_eq!(prompts(&file)[0], original);
    assert_eq!(versions_of(&other, &theirs).await, today);

    // Back to the originals: byte for byte again.
    publish(&company, json!({ "originals": true }))
        .await
        .ok(201);
    let (last, file) = upload(&company, &clerk_here, "vuelta").await;
    read_done(&company, &last).await;
    assert_eq!(prompts(&file)[0], original);
    assert_eq!(versions_of(&company, &last).await, today);
}

/// The list of versions, with what else one may go back to.
async fn listed(company: &Company, query: &str) -> Value {
    let list = company.get(&format!("{INSTRUCTIONS}{query}")).await;
    list.ok(200).clone()
}

/// `(rules, publication id)` of the earlier texts offered, newest first.
async fn earlier(company: &Company) -> Vec<(String, String)> {
    let text = |v: &Value| v.as_str().unwrap().to_string();
    listed(company, "").await["earlier"]
        .as_array()
        .unwrap_or_else(|| panic!("the list says no `earlier`"))
        .iter()
        .map(|p| (text(&p["rules"]), text(&p["publicationId"])))
        .collect()
}

fn offered(rows: &[(&str, &str)]) -> Vec<(String, String)> {
    rows.iter()
        .map(|(rules, id)| (rules.to_string(), id.to_string()))
        .collect()
}

/// Publishes what a new winning test of the version's `rules` found; the publication's id.
async fn publish_edited(company: &Company, id: &str, rules: &str, revision: i32) -> String {
    let body = json!({ "name": "Primera", "rules": rules, "revision": revision });
    put(company, id, body).await.ok(200);
    let test = run_test(company, body_of(id)).await;
    force(company, &test, "verdict = 'better'").await;
    let out = publish(company, json!({ "testId": test })).await;
    out.ok(201)["publicationId"].as_str().unwrap().to_string()
}

async fn go_back(company: &Company, publication: &str) -> String {
    let out = publish(company, json!({ "publicationId": publication })).await;
    out.ok(201)["publicationId"].as_str().unwrap().to_string()
}

/// S73: every text published stays reachable, once, and never the one in force.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn every_text_published_before_can_be_found_to_go_back_to_it() {
    let company = company().await;
    let other = self::company().await;
    reserved(&company, 209).await;
    assert_eq!(earlier(&company).await, offered(&[]));

    let (id, test) = winner(&company, "Primera", "- uno").await;
    let out = publish(&company, json!({ "testId": test })).await;
    let one = out.ok(201)["publicationId"].as_str().unwrap().to_string();
    assert_eq!(earlier(&company).await, offered(&[]), "it is in force");

    // The originals, then the same text again: it is offered by its version, not twice.
    publish(&company, json!({ "originals": true }))
        .await
        .ok(201);
    assert_eq!(
        earlier(&company).await,
        offered(&[]),
        "its version offers it"
    );
    let again = go_back(&company, &one).await;

    let two = publish_edited(&company, &id, "- dos", 0).await;
    assert_eq!(earlier(&company).await, offered(&[("- uno", &again)]));
    let list = listed(&company, "").await;
    assert_eq!(list["versions"][0]["published"]["publicationId"], two);
    let row = &list["earlier"][0];
    assert_eq!(
        (&row["name"], &row["publishedBy"], &row["editedSince"]),
        (&json!("Primera"), &json!("Lab"), &json!(true))
    );
    assert!(row["publishedAt"].is_string(), "{row}");
    assert_eq!(earlier(&other).await, offered(&[]));

    // Going back to it by its id: now the second one is the one only this list offers, unless the
    // version does. Its last publication is what is in force.
    let back = go_back(&company, &again).await;
    assert_eq!(in_force(&company).await["rules"], "- uno");
    assert_eq!(earlier(&company).await, offered(&[("- dos", &two)]));

    // A deleted version offers nothing of its own any more: every text of it is here.
    publish(&company, json!({ "originals": true }))
        .await
        .ok(201);
    assert_eq!(earlier(&company).await, offered(&[("- dos", &two)]));
    mark(&company, &id, "delete").await.ok(200);
    assert_eq!(
        earlier(&company).await,
        offered(&[("- uno", &back), ("- dos", &two)])
    );
    assert_eq!(
        listed(&company, "?deleted=true").await["earlier"],
        json!([])
    );
    assert_eq!(earlier(&other).await, offered(&[]));

    go_back(&company, &two).await;
    assert_eq!(in_force(&company).await["rules"], "- dos");
    assert_eq!(earlier(&company).await, offered(&[("- uno", &back)]));
}

/// S71: publishing while a test reads does not move what that test reads with.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_running_while_something_is_published_keeps_its_copy() {
    let company = company().await;
    let case = reserved(&company, 210).await;
    let originals = rules_of_today(&company).await;
    let (_, winning) = winner(&company, "Gana", "- ganadora").await;
    let used = "UPDATE arconte_settings SET reading_models = ARRAY[$2] WHERE tenant_id = $1";
    let reading_with = async |model: &str| {
        sqlx::query(used)
            .bind(company.id)
            .bind(model)
            .execute(&company.pool)
            .await
            .unwrap();
    };
    let id = version(&company, "Probada", "- probada").await;
    let before = prompts(&case.file).len();
    stub::release(false);
    reading_with("hold/good").await;
    let out = company.post(TESTS, body_of(&id)).await;
    let running = out.ok(201)["id"].as_str().unwrap().to_string();
    // Four at a time: two readings are still to be asked when the publication lands.
    asked(&case, before + 4).await;

    reading_with("read/good").await;
    publish(&company, json!({ "testId": winning }))
        .await
        .ok(201);
    assert_eq!(in_force(&company).await["rules"], "- ganadora");
    stub::release(true);
    company.ended(&running).await;

    let sent = prompts(&case.file)[before..].to_vec();
    let format = format_of(&sent[0]);
    let reading = |rules: &str| {
        let prompt = format!("{format}{rules}");
        sent.iter().filter(|p| **p == prompt).count()
    };
    assert_eq!(
        (sent.len(), reading(&originals), reading("- probada")),
        (6, 3, 3),
        "{sent:#?}"
    );
}
