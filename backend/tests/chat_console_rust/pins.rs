//! The REST responses of the console routes VantiOS also runs (assign, close, reopen, take and
//! return control), pinned whole: the status, the entire body with ids and instants replaced by
//! placeholders, and the `setup_audit_trail` rows each call leaves. They passed before the handlers
//! were split into `*_in_tx` functions shared with VantiOS and must keep passing unchanged.

use super::*;

/// The body with the given strings and every instant replaced by placeholders.
fn norm(v: &Value, names: &[(String, &str)]) -> Value {
    match v {
        Value::String(s) => {
            if let Some((_, name)) = names.iter().find(|(raw, _)| raw == s) {
                return json!(format!("<{name}>"));
            }
            let b = s.as_bytes();
            if s.len() == 27 && b[10] == b'T' && b[26] == b'Z' {
                return json!("<ts>");
            }
            v.clone()
        }
        Value::Array(a) => Value::Array(a.iter().map(|x| norm(x, names)).collect()),
        Value::Object(o) => {
            Value::Object(o.iter().map(|(k, x)| (k.clone(), norm(x, names))).collect())
        }
        _ => v.clone(),
    }
}

fn names(id: Uuid, me: &str, other: &str) -> Vec<(String, &'static str)> {
    vec![
        (id.to_string(), "id"),
        (format!("ct-{}", id.simple()), "session"),
        (me.to_string(), "me"),
        (other.to_string(), "other"),
    ]
}

async fn audit_rows(id: Uuid) -> Vec<(String, Value, Value)> {
    sqlx::query_as(
        "SELECT action, COALESCE(before, 'null'::jsonb), COALESCE(after, 'null'::jsonb) \
         FROM setup_audit_trail WHERE target_type = 'conversation' AND target_key = $1 \
         ORDER BY created_at, id",
    )
    .bind(id.to_string())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// The conversation with its tag (a random suffix) taken out of the display name.
fn pinned(res: &Res, id: Uuid, me: &str, other: &str) -> String {
    let mut body = norm(&res.body, &names(id, me, other));
    if body["displayName"].is_string() {
        body["displayName"] = json!("<name>");
    }
    format!("{} {}", res.status.as_u16(), body)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_routes_keep_their_exact_responses_and_audit_rows() {
    let t = user_with(ACME, &[READ, TRANSFER, CLOSE, TAKE, RETURN]).await;
    let target = user_with(ACME, &[]).await;
    let (me, other) = (sub(&t).to_string(), sub(&target).to_string());
    let tg = tag("pin");
    let id = seed_conversation(ACME, &Spec::new(&tg)).await;
    let mut seen: Vec<String> = Vec::new();

    let res = call(
        Method::POST,
        ACME,
        &path(id, "assign"),
        Some(&t),
        Some(json!({ "userId": other, "group": "ventas" })),
    )
    .await;
    seen.push(format!("assign {}", pinned(&res, id, &me, &other)));
    let res = call(Method::POST, ACME, &path(id, "close"), Some(&t), None).await;
    seen.push(format!("close {}", pinned(&res, id, &me, &other)));
    let res = call(Method::POST, ACME, &path(id, "close"), Some(&t), None).await;
    seen.push(format!("close again {} {}", res.status, res.body["code"]));
    let res = call(Method::POST, ACME, &path(id, "reopen"), Some(&t), None).await;
    seen.push(format!("reopen {}", pinned(&res, id, &me, &other)));
    let res = call(Method::POST, ACME, &path(id, "reopen"), Some(&t), None).await;
    seen.push(format!("reopen again {} {}", res.status, res.body["code"]));
    let res = call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await;
    seen.push(format!("take {}", pinned(&res, id, &me, &other)));
    let res = call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await;
    seen.push(format!("take again {} {}", res.status, res.body["code"]));
    let res = call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": false, "unassign": true })),
    )
    .await;
    seen.push(format!("return {}", pinned(&res, id, &me, &other)));
    let res = call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": false })),
    )
    .await;
    seen.push(format!("return again {} {}", res.status, res.body["code"]));
    let n = names(id, &me, &other);
    for (action, before, after) in audit_rows(id).await {
        seen.push(format!(
            "audit {action} {} -> {}",
            norm(&before, &n),
            norm(&after, &n)
        ));
    }
    let seen = seen.join("\n");
    assert_eq!(
        seen,
        include_str!("pins.expected.txt").trim_end(),
        "\n{seen}"
    );
}
