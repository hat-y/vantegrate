//! The versions of the reading rules (S49-S51).

use reqwest::Method;
use serde_json::{Value, json};

use super::support::*;

pub const INSTRUCTIONS: &str = "/api/v1/admin/lab/instructions";

pub async fn rules_of_today(company: &Company) -> String {
    let list = company.get(INSTRUCTIONS).await;
    list.ok(200)["current"]["rules"]
        .as_str()
        .unwrap()
        .to_string()
}

pub async fn version(company: &Company, name: &str, rules: &str) -> String {
    let body = json!({ "name": name, "rules": rules });
    let out = company.post(INSTRUCTIONS, body).await;
    out.ok(201)["id"].as_str().unwrap().to_string()
}

pub async fn put(company: &Company, id: &str, body: Value) -> Res {
    let path = format!("{INSTRUCTIONS}/{id}");
    company
        .call(Method::PUT, &path, Some(&company.token), Some(body))
        .await
}

pub async fn mark(company: &Company, id: &str, what: &str) -> Res {
    company
        .post(&format!("{INSTRUCTIONS}/{id}/{what}"), json!({}))
        .await
}

async fn names(company: &Company, query: &str) -> Vec<String> {
    let list = company.get(&format!("{INSTRUCTIONS}{query}")).await;
    list.ok(200)["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap().to_string())
        .collect()
}

pub fn pointer(res: &Res) -> String {
    res.refused(422, "VALIDATION_ERROR")["errors"][0]["pointer"]
        .as_str()
        .unwrap()
        .to_string()
}

async fn stored(company: &Company) -> i64 {
    company
        .count("SELECT count(*) FROM lab_instructions WHERE tenant_id = $1")
        .await
}

/// S50: the rules of today come with the list and are not one of the versions; a version starts
/// from them.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_rules_of_today_are_returned_and_a_new_version_starts_from_them() {
    let company = Company::new().await;
    let list = company.get(INSTRUCTIONS).await;
    let list = list.ok(200);
    assert_eq!(list["versions"], json!([]));
    let today = list["current"]["rules"].as_str().unwrap();
    assert!(today.starts_with("- El proveedor"), "{today}");
    assert!(
        !today.contains("tipoDocumento\":\""),
        "the format is not told"
    );
    assert!(!today.contains("Sos Arconte"));

    let out = company
        .post(INSTRUCTIONS, json!({ "name": "  Más corta " }))
        .await;
    let out = out.ok(201);
    assert_eq!(
        (&out["name"], &out["rules"], &out["revision"]),
        (&json!("Más corta"), &json!(today), &json!(0))
    );
    assert_eq!(
        (&out["deletedAt"], &out["lastTest"]),
        (&Value::Null, &Value::Null)
    );
    assert!(out["createdAt"].is_string() && out["updatedAt"].is_string());
    let id = out["id"].as_str().unwrap();
    assert_eq!(
        company.get(&format!("{INSTRUCTIONS}/{id}")).await.ok(200),
        out
    );
    assert_eq!(names(&company, "").await, ["Más corta"]);
}

/// S50: 1 to 80 characters of name, unique among the live ones without looking at capitals; 1 to
/// 20,000 of rules.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_name_and_the_rules_have_their_limits_and_the_name_is_not_repeated() {
    let company = Company::new().await;
    for (body, at) in [
        (json!({ "name": "  " }), "/name"),
        (json!({ "name": "ñ".repeat(81) }), "/name"),
        (json!({ "name": "a\u{0}b" }), "/name"),
        (json!({ "name": "A", "rules": " \n " }), "/rules"),
        (
            json!({ "name": "A", "rules": "ñ".repeat(20_001) }),
            "/rules",
        ),
        (json!({ "name": "A", "rules": "a\u{0}b" }), "/rules"),
    ] {
        assert_eq!(pointer(&company.post(INSTRUCTIONS, body).await), at);
    }
    assert_eq!(stored(&company).await, 0);

    let long = "ñ".repeat(80);
    version(&company, &long, &"é".repeat(20_000)).await;
    let other = version(&company, "Árbol", "- una regla").await;
    company
        .post(INSTRUCTIONS, json!({ "name": "áRBOL" }))
        .await
        .refused(409, "LAB_INSTRUCTIONS_NAME_TAKEN");
    for same in ["Las de hoy", "Á\u{200b}rbol", " \u{202e}árbol\n"] {
        company
            .post(INSTRUCTIONS, json!({ "name": same }))
            .await
            .refused(409, "LAB_INSTRUCTIONS_NAME_TAKEN");
    }
    put(
        &company,
        &other,
        json!({ "name": long.to_uppercase(), "rules": "- r", "revision": 0 }),
    )
    .await
    .refused(409, "LAB_INSTRUCTIONS_NAME_TAKEN");
    assert_eq!(stored(&company).await, 2);
    // Its own name in other capitals is not a repeat.
    let out = put(
        &company,
        &other,
        json!({ "name": "ÁRBOL", "rules": "- una regla", "revision": 0 }),
    )
    .await;
    assert_eq!(out.ok(200)["name"], "ÁRBOL");
}

/// S50: edited with a revision; deleting is taken back; the history names no rules.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_version_is_edited_on_its_revision_deleted_and_restored() {
    let company = Company::new().await;
    let id = version(&company, "A", "- secreta uno").await;
    let edit = json!({ "name": "B", "rules": "- secreta dos", "revision": 0 });
    let out = put(&company, &id, edit.clone()).await;
    let out = out.ok(200);
    assert_eq!(
        (&out["name"], &out["rules"], &out["revision"]),
        (&json!("B"), &json!("- secreta dos"), &json!(1))
    );
    put(&company, &id, edit)
        .await
        .refused(409, "LAB_INSTRUCTIONS_CHANGED");
    let same = json!({ "name": "B", "rules": "- secreta dos", "revision": 1 });
    assert_eq!(
        put(&company, &id, same).await.ok(200)["revision"],
        1,
        "nothing changed"
    );

    let gone = mark(&company, &id, "delete").await;
    assert!(gone.ok(200)["deletedAt"].is_string());
    mark(&company, &id, "delete").await.ok(200);
    assert!(names(&company, "").await.is_empty());
    assert_eq!(names(&company, "?deleted=true").await, ["B"]);
    put(
        &company,
        &id,
        json!({ "name": "C", "rules": "- r", "revision": 1 }),
    )
    .await
    .refused(404, "NOT_FOUND");

    // Its name is free while it is deleted, and taken back only if nobody has it.
    let other = version(&company, "b", "- r").await;
    mark(&company, &id, "restore")
        .await
        .refused(409, "LAB_INSTRUCTIONS_NAME_TAKEN");
    mark(&company, &other, "delete").await.ok(200);
    let back = mark(&company, &id, "restore").await;
    assert_eq!(back.ok(200)["deletedAt"], Value::Null);
    assert_eq!(names(&company, "").await, ["B"]);

    let history: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT action, after::text FROM setup_audit_trail \
         WHERE tenant_id = $1 AND target_type = 'instructions' AND target_key = $2 \
         ORDER BY created_at, id",
    )
    .bind(company.id)
    .bind(&id)
    .fetch_all(&company.pool)
    .await
    .unwrap();
    let actions: Vec<&str> = history.iter().map(|h| h.0.as_str()).collect();
    assert_eq!(actions, ["create", "update", "delete", "restore"]);
    assert!(!format!("{history:?}").contains("secreta"));
}

/// S50: another company neither sees nor changes a version.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_version_of_a_company_is_not_seen_from_another() {
    let (mine, other) = (Company::new().await, Company::new().await);
    let id = version(&mine, "A", "- r").await;
    assert!(names(&other, "").await.is_empty());
    let path = format!("{INSTRUCTIONS}/{id}");
    other.get(&path).await.refused(404, "NOT_FOUND");
    put(
        &other,
        &id,
        json!({ "name": "Z", "rules": "- z", "revision": 0 }),
    )
    .await
    .refused(404, "NOT_FOUND");
    for what in ["delete", "restore"] {
        mark(&other, &id, what).await.refused(404, "NOT_FOUND");
    }
    mine.get(&format!("{INSTRUCTIONS}/nope"))
        .await
        .refused(404, "NOT_FOUND");
    assert_eq!(mine.get(&path).await.ok(200)["name"], "A");
    // And the same name is free there.
    version(&other, "A", "- r").await;
}

/// S50: the ones that arrive together: one keeps the name, one keeps the revision.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn writers_sent_together_get_one_name_and_one_revision() {
    let company = Company::new().await;
    let make =
        |name: &'static str| company.post(INSTRUCTIONS, json!({ "name": name, "rules": "- r" }));
    let out = tokio::join!(
        make("Carrera"),
        make("CARRERA"),
        make("carrera"),
        make("Carrera ")
    );
    let mut got = [out.0, out.1, out.2, out.3].map(|r| r.status.as_u16());
    got.sort_unstable();
    assert_eq!(got, [201, 409, 409, 409]);

    let id = version(&company, "Revisión", "- r").await;
    let edit = |rules: &'static str| {
        put(
            &company,
            &id,
            json!({ "name": "Revisión", "rules": rules, "revision": 0 }),
        )
    };
    let out = tokio::join!(edit("- a"), edit("- b"), edit("- c"), edit("- d"));
    let mut got = [out.0, out.1, out.2, out.3].map(|r| r.status.as_u16());
    got.sort_unstable();
    assert_eq!(got, [200, 409, 409, 409]);
}
