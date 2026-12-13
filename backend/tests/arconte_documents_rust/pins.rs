//! The reprocess and export routes VantiOS also runs, pinned whole before their handlers were
//! split into `*_in_tx` functions: status, headers, the entire body with ids and instants replaced,
//! the job enqueued and the audit rows (none: these routes have never audited).

use super::*;

fn scrub(v: &Value, names: &[(String, &str)]) -> Value {
    match v {
        Value::String(s) => {
            if let Some((_, n)) = names.iter().find(|(raw, _)| raw == s) {
                return json!(format!("<{n}>"));
            }
            let b = s.as_bytes();
            if s.len() >= 20 && b[4] == b'-' && b[10] == b'T' && s.ends_with('Z') {
                return json!("<ts>");
            }
            v.clone()
        }
        Value::Array(a) => Value::Array(a.iter().map(|x| scrub(x, names)).collect()),
        Value::Object(o) => Value::Object(
            o.iter()
                .map(|(k, x)| (k.clone(), scrub(x, names)))
                .collect(),
        ),
        _ => v.clone(),
    }
}

fn fixed(status: &'static str, supplier: &str, number: &str) -> Seed {
    let mut seed = Seed::new(status).supplier(supplier);
    seed.number = number.to_string();
    seed
}

async fn audit_count(id: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE target_key = $1 AND section = 'arconte'",
    )
    .bind(id.to_string())
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn reading_jobs(id: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload::text LIKE $1",
    )
    .bind(format!("%{id}%"))
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reprocess_and_export_keep_their_exact_responses_and_write_no_audit() {
    let t = admin(ACME).await;
    let mut seen: Vec<String> = Vec::new();

    // Reprocess.
    let (id, code) = insert_doc(ACME, &fixed("review", "Pin Reproceso SA", "0001-PIN-R")).await;
    let names = vec![(id.to_string(), "id"), (code.clone(), "code")];
    let res = post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None).await;
    seen.push(format!(
        "reprocess {} {}",
        res.status.as_u16(),
        scrub(&res.json(), &names)
    ));
    seen.push(format!(
        "jobs {} audit {}",
        reading_jobs(id).await,
        audit_count(id).await
    ));
    let res = post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None).await;
    seen.push(format!(
        "reprocess again {} {}",
        res.status.as_u16(),
        res.json()["code"]
    ));
    let res = post(
        ACME,
        &format!("{API}/documents/{}/reprocess", Uuid::now_v7()),
        &t,
        None,
    )
    .await;
    seen.push(format!(
        "reprocess unknown {} {}",
        res.status.as_u16(),
        res.json()["code"]
    ));

    // Export.
    let (id, code) = insert_doc(ACME, &fixed("approved", "Pin Export SA", "0001-PIN-E")).await;
    insert_line(
        id,
        1,
        Some("P-1"),
        "Tornillo",
        "10",
        Some("u"),
        "100.5",
        "1005",
    )
    .await;
    let res = post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"format": "csv", "ids": [id]})),
    )
    .await;
    let disposition = res.header("content-disposition");
    let name_ok = disposition.starts_with("attachment; filename=\"arconte-export-")
        && disposition.ends_with(".csv\"");
    seen.push(format!(
        "export {} {} disposition_ok={name_ok}",
        res.status.as_u16(),
        res.header("content-type"),
    ));
    seen.push(
        res.text()
            .replace(&code, "<code>")
            .replace(&id.to_string(), "<id>"),
    );
    seen.push(format!(
        "status {} audit {}",
        status_of(id).await,
        audit_count(id).await
    ));
    let res = post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"format": "csv", "ids": [Uuid::now_v7()]})),
    )
    .await;
    seen.push(format!(
        "export none {} {}",
        res.status.as_u16(),
        res.json()["code"]
    ));
    let seen = seen.join("\n");
    assert_eq!(
        seen,
        include_str!("pins.expected.txt").trim_end(),
        "\n{seen}"
    );
}
