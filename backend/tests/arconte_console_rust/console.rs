//! The console API: filters, counts, pagination, gates and tenant isolation. Fixtures are rows
//! inserted with superuser SQL; a unique token in each display name isolates a test's rows from the
//! rest of the tenant's data (the counts are asserted as deltas).

use super::*;

struct Fixture {
    conversation: Uuid,
    code: String,
}

/// A conversation of `host`'s tenant with one document.
async fn conversation_with(
    host: &str,
    token: &str,
    channel: &str,
    status: &str,
    supplier: &str,
    assigned_to: Option<Uuid>,
) -> Fixture {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let conversation = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            assigned_user_id) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(conversation)
    .bind(tenant)
    .bind(channel)
    .bind(unique("sk-"))
    .bind(format!("{token} {supplier}"))
    .bind(assigned_to)
    .execute(&pool)
    .await
    .unwrap();
    let code: String = sqlx::query_scalar(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, conversation_id, supplier_name, file_name) \
         VALUES ($1, $2, $3, 'whatsapp', $4, $5, 'f.pdf') RETURNING code",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(status)
    .bind(conversation)
    .bind(supplier)
    .fetch_one(&pool)
    .await
    .unwrap();
    Fixture { conversation, code }
}

fn ids(list: &Value) -> Vec<String> {
    list["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["conversation"]["id"].as_str().unwrap().to_string())
        .collect()
}

async fn only(token: &str, query: &str, expected: &[&Fixture]) {
    let mut got = ids(&list(token, query).await);
    got.sort();
    let mut want: Vec<String> = expected
        .iter()
        .map(|f| f.conversation.to_string())
        .collect();
    want.sort();
    assert_eq!(got, want, "{query}");
}

async fn list(token: &str, query: &str) -> Value {
    get(ACME, &format!("{API}/conversations?{query}"), token)
        .await
        .ok(200)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_lists_only_conversations_with_documents_and_filters_them() {
    let t = admin(ACME).await;
    let me = sub(&t);
    let before = list(&t, "limit=1").await["counts"].clone();
    let token = unique("flt");
    let review = conversation_with(
        ACME,
        &token,
        "Whatsapp",
        "review",
        "Pampa Norte S.R.L.",
        None,
    )
    .await;
    let error = conversation_with(ACME, &token, "Whatsapp", "error", "Ferretería Sur", None).await;
    let approved = conversation_with(
        ACME,
        &token,
        "Web",
        "approved",
        "Pampa Norte S.R.L.",
        Some(me),
    )
    .await;
    let exported =
        conversation_with(ACME, &token, "Whatsapp", "exported", "Imprenta Sur", None).await;
    // A conversation without documents never shows, nor does one whose document was deleted.
    let pool = sql().await;
    let bare = Uuid::now_v7();
    sqlx::query("INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name) VALUES ($1, $2, 'Whatsapp', $3, $4)")
        .bind(bare).bind(tenant_id(&pool, ACME).await).bind(unique("sk-")).bind(format!("{token} sin documentos"))
        .execute(&pool).await.unwrap();
    let gone = conversation_with(ACME, &token, "Whatsapp", "review", "Borrado", None).await;
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE conversation_id = $1")
        .bind(gone.conversation)
        .execute(&pool)
        .await
        .unwrap();

    let s = |f: &Fixture| f.conversation.to_string();
    let all = list(&t, &format!("search={token}")).await;
    let mut got = ids(&all);
    got.sort();
    let mut want = vec![s(&review), s(&error), s(&approved), s(&exported)];
    want.sort();
    assert_eq!(got, want, "{all}");
    let row = all["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["conversation"]["id"] == s(&review).as_str())
        .unwrap();
    assert_eq!(
        row["latestDocument"],
        json!({"code": review.code, "status": "review", "supplierName": "Pampa Norte S.R.L."})
    );
    assert_eq!(row["documentCount"], 1);
    assert_eq!(row["conversation"]["channel"], "Whatsapp");

    only(&t, &format!("search={token}&view=review"), &[&review]).await;
    only(&t, &format!("search={token}&view=error"), &[&error]).await;
    only(&t, &format!("search={token}&view=approved"), &[&approved]).await;
    only(&t, &format!("search={token}&view=exported"), &[&exported]).await;
    only(&t, &format!("search={token}&view=mine"), &[&approved]).await;
    only(&t, &format!("search={token}&canal=Web"), &[&approved]).await;
    only(&t, &format!("search={token}&estado=error"), &[&error]).await;
    only(
        &t,
        &format!("search={token}&proveedor=pampa"),
        &[&review, &approved],
    )
    .await;
    only(
        &t,
        &format!("search={token}&proveedor=pampa&canal=Whatsapp&estado=review"),
        &[&review],
    )
    .await;
    // A view that is a status and a different `estado` cannot both hold.
    only(&t, &format!("search={token}&view=review&estado=error"), &[]).await;
    // Search reaches the document code too.
    only(&t, &format!("search={}", error.code), &[&error]).await;

    // The counts are per view, over the tenant: four conversations came in, each in its own view.
    let after = list(&t, "limit=1").await["counts"].clone();
    let delta = |k: &str| after[k].as_i64().unwrap() - before[k].as_i64().unwrap();
    assert_eq!(
        [
            delta("all"),
            delta("review"),
            delta("error"),
            delta("approved"),
            delta("mine"),
            delta("exported")
        ],
        [4, 1, 1, 1, 1, 1]
    );

    // Pages follow the newest message; the cursor continues without repeating.
    let first = list(&t, &format!("search={token}&limit=3")).await;
    assert_eq!(first["conversations"].as_array().unwrap().len(), 3);
    let cursor = first["nextCursor"]
        .as_str()
        .expect("a next page")
        .to_string();
    let second = list(&t, &format!("search={token}&limit=3&cursor={cursor}")).await;
    assert_eq!(second["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(second["nextCursor"], Value::Null);
    let mut paged = ids(&first);
    paged.extend(ids(&second));
    paged.sort();
    paged.dedup();
    assert_eq!(paged.len(), 4);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_query_values_are_validation_errors_that_change_nothing() {
    let t = admin(ACME).await;
    for (query, pointer) in [
        ("view=todo", "/view"),
        ("estado=listo", "/estado"),
        ("canal=Fax", "/canal"),
        ("limit=0", "/limit"),
        ("limit=101", "/limit"),
        ("cursor=nope", "/cursor"),
    ] {
        let res = get(ACME, &format!("{API}/conversations?{query}"), &t).await;
        let body = res.problem(400, "VALIDATION_ERROR");
        assert_eq!(body["errors"][0]["pointer"], pointer, "{query}: {body}");
    }
    let res = get(
        ACME,
        &format!("{API}/conversations/not-a-uuid/documents"),
        &t,
    )
    .await;
    res.problem(404, "CONVERSATION_NOT_FOUND");
    let res = get(
        ACME,
        &format!("{API}/conversations/{}/documents", Uuid::now_v7()),
        &t,
    )
    .await;
    res.problem(404, "CONVERSATION_NOT_FOUND");
    let res = get(
        ACME,
        &format!("{API}/conversations/{}/messages", Uuid::now_v7()),
        &t,
    )
    .await;
    res.problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_gates_are_the_licence_the_app_and_a_documents_or_chat_read_grant() {
    let path = format!("{API}/conversations");
    assert_eq!(get(ACME, &path, "").await.status.as_u16(), 401);
    // No read grant at all.
    let none = user_with(ACME, &["app.arconte:visible"]).await;
    get(ACME, &path, &none).await.problem(403, "FORBIDDEN");
    // Reading the documents is enough...
    let docs = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    get(ACME, &path, &docs).await.ok(200);
    // ...and so is the chat console's read tool, but the app is still needed.
    let chat = user_with(
        ACME,
        &["app.arconte:visible", "tool.chat-console-read:execute"],
    )
    .await;
    get(ACME, &path, &chat).await.ok(200);
    let no_app = user_with(ACME, &["tool.chat-console-read:execute"]).await;
    get(ACME, &path, &no_app).await.problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_tenant_never_sees_another_tenants_conversations_or_documents() {
    let token = unique("iso");
    let foreign = conversation_with(GLOBEX, &token, "Whatsapp", "review", "Ajeno S.A.", None).await;
    let own = conversation_with(ACME, &token, "Whatsapp", "review", "Propio S.A.", None).await;
    let t = admin(ACME).await;
    let seen = ids(&list(&t, &format!("search={token}")).await);
    assert_eq!(seen, vec![own.conversation.to_string()]);
    for tail in ["documents", "messages"] {
        let res = get(
            ACME,
            &format!("{API}/conversations/{}/{tail}", foreign.conversation),
            &t,
        )
        .await;
        res.problem(404, "CONVERSATION_NOT_FOUND");
    }
    // The document of a conversation of acme cannot be linked to globex's: the composite FK refuses.
    let pool = sql().await;
    let linked = sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, conversation_id) \
         VALUES ($1, $2, 'review', 'whatsapp', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool, GLOBEX).await)
    .bind(own.conversation)
    .execute(&pool)
    .await;
    assert!(
        linked.is_err(),
        "a document must not link to another tenant's conversation"
    );
}
