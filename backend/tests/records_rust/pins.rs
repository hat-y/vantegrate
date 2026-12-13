//! Soft delete and restore, pinned whole before the handlers were split into the
//! `soft_delete_or_restore_in_tx` that VantiOS also runs: statuses, empty bodies, problem codes,
//! the record audit rows (operation, old and new value, actor, object version) and the absence of
//! any `setup_audit_trail` row.

use super::rules::setup;
use super::*;

/// `(operation, old, new, actor, object version, target type)`.
type AuditRow = (
    String,
    Option<Value>,
    Option<Value>,
    Option<Uuid>,
    i32,
    String,
);

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn delete_and_restore_keep_their_exact_responses_and_audit_rows() {
    let (host, t, obj) = setup().await;
    let manager = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &manager,
        &resource(&obj),
        &["read", "delete", "modify_all"],
    )
    .await;
    let reader = new_user(&host, &t).await;
    grant_on(&host, &t, &reader, &resource(&obj), &["read"]).await;
    let id = id_of(&create(&host, &t, &obj, json!({ "Name": "Pin", "Tx": "abc" })).await);
    let uuid: Uuid = id.parse().unwrap();
    let mut seen: Vec<String> = Vec::new();
    let line = |what: &str, res: &Res| {
        let mut body = res.body.clone();
        if body["traceId"].is_string() {
            body["traceId"] = json!("<trace>");
        }
        format!("{what} {} {} {body}", res.status.as_u16(), res.content_type)
    };

    seen.push(line(
        "reader delete",
        &action(&host, &reader, &obj, &id, "delete").await,
    ));
    seen.push(line(
        "bad id",
        &action(&host, &manager, &obj, "nope", "delete").await,
    ));
    seen.push(line(
        "restore live",
        &action(&host, &manager, &obj, &id, "restore").await,
    ));
    seen.push(line(
        "delete",
        &action(&host, &manager, &obj, &id, "delete").await,
    ));
    seen.push(line(
        "delete again",
        &action(&host, &manager, &obj, &id, "delete").await,
    ));
    seen.push(line(
        "restore",
        &action(&host, &manager, &obj, &id, "restore").await,
    ));
    let rows: Vec<AuditRow> = sqlx::query_as(
        "SELECT operation, old_value, new_value, actor_id, object_version, target_type \
         FROM custom_object_record_audit WHERE record_id = $1 ORDER BY created_at, id",
    )
    .bind(uuid)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    for (op, old, new, actor, version, target) in rows {
        let actor = if actor == Some(sub(&manager)) {
            "manager"
        } else if actor == Some(sub(&t)) {
            "admin"
        } else {
            "other"
        };
        seen.push(format!(
            "audit {op} {old:?} {new:?} {actor} v{version} {target}"
        ));
    }
    let setup_rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE target_key = $1")
            .bind(&id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    seen.push(format!("setup audit rows {setup_rows}"));
    let seen = seen
        .join("\n")
        .replace(&id, "<id>")
        .replace(&records(&obj), "<records>")
        .replace(&resource(&obj), "<resource>")
        .replace(&stored(&obj), "<stored>");
    assert_eq!(
        seen,
        include_str!("pins.expected.txt").trim_end(),
        "\n{seen}"
    );
}
