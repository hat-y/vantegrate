//! The order action routes, pinned whole before `orders::action` was split into the
//! `transition_in_tx` that VantiOS' confirmation also runs: status, content type and complete
//! body of every action (the success body and each problem), plus the record audit rows, the stock
//! ledger and the absence of any `setup_audit_trail` row.

use super::*;

/// `(operation, old, new, actor, object version)`.
type AuditRow = (String, Option<Value>, Option<Value>, Option<Uuid>, i32);

/// Ids and moments are different on every run: they become labels, so the text is stable.
fn mask(v: &mut Value, ids: &[(String, &str)]) {
    match v {
        Value::String(s) => {
            if let Some((_, label)) = ids.iter().find(|(id, _)| id == s) {
                *s = (*label).to_string();
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|i| mask(i, ids)),
        Value::Object(map) => {
            for (key, value) in map.iter_mut() {
                match key.as_str() {
                    "createdAt" | "updatedAt" | "traceId" | "objectId" | "customerId"
                        if value.is_string() =>
                    {
                        *value = json!(format!("<{key}>"));
                    }
                    "Name" | "orderNumber" | "productName" if value.is_string() => {
                        *value = json!(format!("<{key}>"));
                    }
                    _ => mask(value, ids),
                }
            }
        }
        _ => {}
    }
}

fn line(what: &str, res: &Res, ids: &[(String, &str)]) -> String {
    let mut body = res.body.clone();
    mask(&mut body, ids);
    let mut text = format!("{what} {} {} {body}", res.status.as_u16(), res.content_type);
    for (id, label) in ids {
        text = text.replace(id.as_str(), label);
    }
    text
}

async fn audit_of(order: &str) -> Vec<AuditRow> {
    sqlx::query_as(
        "SELECT operation, old_value, new_value, actor_id, object_version \
         FROM custom_object_record_audit WHERE record_id = $1 ORDER BY created_at, id",
    )
    .bind(order.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_order_actions_keep_their_exact_responses_audit_rows_and_stock_moves() {
    let host = acme();
    let admin_token = admin(&host).await;
    let admin_id = sub(&admin_token);
    let editor = new_user(&host, &admin_token).await;
    grant_on(
        &host,
        &admin_token,
        &editor,
        "customers",
        &["read", "create"],
    )
    .await;
    grant_on(
        &host,
        &admin_token,
        &editor,
        "orders",
        &["read", "create", "edit"],
    )
    .await;
    grant_steps(&host, &admin_token, &editor).await;
    let editor_id = sub(&editor);
    let reader = new_user(&host, &admin_token).await;
    grant_on(&host, &admin_token, &reader, "orders", &["read"]).await;

    let p = product(&host, &admin_token, 10, 41_250).await;
    let short = product(&host, &admin_token, 1, 100).await;
    let walk = draft(&host, &admin_token, &[(&p, 3)]).await;
    let c = customer(&host, &editor).await;
    let mine = make_order(&host, &editor, &c, &[(&p, 2)]).await;
    mine.assert_status(201);
    let lacking = draft(&host, &admin_token, &[(&short, 2)]).await;
    let to_cancel = draft(&host, &admin_token, &[(&p, 1)]).await;

    let items = |o: &Res| o.body["items"][0]["id"].as_str().unwrap().to_string();
    let ids: Vec<(String, &str)> = vec![
        (walk.id(), "<walk>"),
        (mine.id(), "<mine>"),
        (lacking.id(), "<lacking>"),
        (to_cancel.id(), "<cancel>"),
        (items(&walk), "<walk-item>"),
        (items(&mine), "<mine-item>"),
        (items(&lacking), "<lacking-item>"),
        (items(&to_cancel), "<cancel-item>"),
        (p.clone(), "<p>"),
        (short.clone(), "<short>"),
        (admin_id.to_string(), "<admin>"),
        (editor_id.to_string(), "<editor>"),
    ];
    let numbers = [&walk, &mine, &lacking, &to_cancel].map(|o| o.number());
    let names = [&walk, &mine, &lacking, &to_cancel]
        .map(|o| o.body["data"]["Name"].as_str().unwrap().to_string());
    let mut seen: Vec<String> = Vec::new();

    // Refusals before any order is touched.
    seen.push(line(
        "reader confirm",
        &act(&host, &reader, &walk.id(), "confirm", None).await,
        &ids,
    ));
    seen.push(line(
        "unknown action",
        &act(&host, &admin_token, &walk.id(), "teleport", None).await,
        &ids,
    ));
    seen.push(line(
        "bad id",
        &act(&host, &admin_token, "nope", "confirm", None).await,
        &ids,
    ));
    let missing = Uuid::now_v7().to_string();
    let mut with_missing = ids.clone();
    with_missing.push((missing.clone(), "<missing>"));
    seen.push(line(
        "missing order",
        &act(&host, &admin_token, &missing, "ship", None).await,
        &with_missing,
    ));
    seen.push(line(
        "editor rollback (no modify_all)",
        &act(&host, &editor, &mine.id(), "rollback", None).await,
        &ids,
    ));
    seen.push(line(
        "ship a draft",
        &act(&host, &admin_token, &walk.id(), "ship", None).await,
        &ids,
    ));
    seen.push(line(
        "deliver a draft",
        &act(&host, &admin_token, &walk.id(), "deliver", None).await,
        &ids,
    ));
    seen.push(line(
        "rollback a draft",
        &act(&host, &admin_token, &walk.id(), "rollback", None).await,
        &ids,
    ));
    seen.push(line(
        "confirm short stock",
        &act(&host, &admin_token, &lacking.id(), "confirm", None).await,
        &ids,
    ));

    // The whole life of one order.
    for what in [
        "confirm", "confirm", "rollback", "confirm", "ship", "cancel", "deliver", "deliver",
        "confirm",
    ] {
        seen.push(line(
            &format!("walk {what}"),
            &act(&host, &admin_token, &walk.id(), what, None).await,
            &ids,
        ));
    }
    // The editor's own order: confirm and ship, then a cancel that comes too late.
    for what in ["confirm", "ship", "cancel"] {
        seen.push(line(
            &format!("mine {what}"),
            &act(&host, &editor, &mine.id(), what, None).await,
            &ids,
        ));
    }
    // A draft cancelled, then every action refused.
    for what in ["cancel", "cancel", "confirm", "rollback"] {
        seen.push(line(
            &format!("cancelled {what}"),
            &act(&host, &admin_token, &to_cancel.id(), what, None).await,
            &ids,
        ));
    }

    // What each action left behind: audit rows, ledger, stock, no setup audit row.
    for (label, order) in [
        ("walk", &walk),
        ("mine", &mine),
        ("lacking", &lacking),
        ("cancel", &to_cancel),
    ] {
        for (op, old, new, actor, version) in audit_of(&order.id()).await {
            let actor = match actor {
                Some(a) if a == admin_id => "admin",
                Some(a) if a == editor_id => "editor",
                _ => "other",
            };
            let status = |v: &Option<Value>| {
                v.as_ref()
                    .map(|d| d["status"].as_str().unwrap_or("-").to_string())
            };
            let keys = |v: &Option<Value>| {
                v.as_ref()
                    .and_then(Value::as_object)
                    .map(|m| m.keys().cloned().collect::<Vec<_>>())
            };
            seen.push(format!(
                "audit {label} {op} {:?}->{:?} {:?} {actor} v{version}",
                status(&old),
                status(&new),
                keys(&new)
            ));
        }
        let setup_rows: i64 =
            sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE target_key = $1")
                .bind(order.id())
                .fetch_one(&sql().await)
                .await
                .unwrap();
        seen.push(format!("setup audit rows {label} {setup_rows}"));
        seen.push(format!(
            "movements {label} {}",
            order_movements(&order.id()).await
        ));
    }
    seen.push(format!(
        "ledger p {:?} stock {:?}",
        ledger(&p).await,
        stock_of(&p).await
    ));
    seen.push(format!(
        "ledger short {:?} stock {:?}",
        ledger(&short).await,
        stock_of(&short).await
    ));

    let mut seen = seen.join("\n");
    for (i, n) in numbers.iter().enumerate() {
        seen = seen.replace(n, &format!("<number{i}>"));
    }
    for (i, n) in names.iter().enumerate() {
        seen = seen.replace(n, &format!("<name{i}>"));
    }
    assert_eq!(
        seen,
        include_str!("pins.expected.txt").trim_end(),
        "\n{seen}"
    );
}
