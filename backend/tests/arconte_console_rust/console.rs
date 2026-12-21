//! The console API: filters, counts, pagination, gates and tenant isolation. Fixtures are rows
//! inserted with superuser SQL; a unique token in each display name isolates a test's rows from the
//! rest of the tenant's data (the counts are asserted as deltas).

use super::*;

struct Fixture {
    conversation: Uuid,
    code: String,
    document: Uuid,
}

const CHAT: &str = "/api/chat";

/// A conversation of `host`'s tenant with no document.
async fn bare_conversation(host: &str, token: &str) -> Uuid {
    let pool = sql().await;
    let conversation = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name) \
         VALUES ($1, $2, 'Whatsapp', $3, $4)",
    )
    .bind(conversation)
    .bind(tenant_id(&pool, host).await)
    .bind(unique("sk-"))
    .bind(format!("{token} sin documentos"))
    .execute(&pool)
    .await
    .unwrap();
    conversation
}

/// A document of `conversation`, created `age_secs` seconds ago (the newest one is the latest).
async fn add_document(
    host: &str,
    conversation: Uuid,
    status: &str,
    supplier: &str,
    age_secs: i64,
) -> (Uuid, String) {
    let pool = sql().await;
    let id = Uuid::now_v7();
    let code: String = sqlx::query_scalar(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, conversation_id, \
            supplier_name, file_name, created_at) \
         VALUES ($1, $2, $3, 'whatsapp', $4, $5, 'f.pdf', clock_timestamp() - make_interval(secs => $6)) \
         RETURNING code",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(status)
    .bind(conversation)
    .bind(supplier)
    .bind(age_secs as f64)
    .fetch_one(&pool)
    .await
    .unwrap();
    (id, code)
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
    let (document, code) = add_document(host, conversation, status, supplier, 0).await;
    Fixture {
        conversation,
        code,
        document,
    }
}

/// Runs `body` with `keys` revoked from acme's licences, and licenses them again afterwards (also
/// when the body fails).
async fn without_modules<F>(keys: &'static [&'static str], body: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    for key in keys {
        sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2")
            .bind(tenant)
            .bind(*key)
            .execute(&pool)
            .await
            .unwrap();
    }
    let outcome = tokio::spawn(body).await;
    for key in keys {
        sqlx::query(
            "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) \
             ON CONFLICT DO NOTHING",
        )
        .bind(tenant)
        .bind(*key)
        .execute(&pool)
        .await
        .unwrap();
    }
    outcome.unwrap();
}

fn ids(list: &Value) -> Vec<String> {
    list["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap().to_string())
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

/// The Arconte-mode list of the chat console.
async fn list(token: &str, query: &str) -> Value {
    get(
        ACME,
        &format!("{CHAT}/conversations?scope=arconte&{query}"),
        token,
    )
    .await
    .ok(200)
}

async fn counts(token: &str) -> Value {
    get(ACME, &format!("{CHAT}/views/counts?scope=arconte"), token)
        .await
        .ok(200)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn scope_arconte_lists_only_conversations_with_documents_and_filters_them() {
    let t = admin(ACME).await;
    let me = sub(&t);
    let before = counts(&t).await["arconte"].clone();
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
    let bare = bare_conversation(ACME, &token).await;
    let gone = conversation_with(ACME, &token, "Whatsapp", "review", "Borrado", None).await;
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE conversation_id = $1")
        .bind(gone.conversation)
        .execute(&pool)
        .await
        .unwrap();
    // The views and `estado` go by the LATEST document: this one was in review, then approved.
    let twice = conversation_with(ACME, &token, "Whatsapp", "review", "Doble S.A.", None).await;
    let (newer, newer_code) =
        add_document(ACME, twice.conversation, "approved", "Doble S.A.", 0).await;
    sqlx::query(
        "UPDATE arconte_documents SET created_at = created_at - interval '1 hour' WHERE id = $1",
    )
    .bind(twice.document)
    .execute(&pool)
    .await
    .unwrap();

    let s = |f: &Fixture| f.conversation.to_string();
    let all = list(&t, &format!("search={token}")).await;
    let mut got = ids(&all);
    got.sort();
    let mut want = vec![s(&review), s(&error), s(&approved), s(&exported), s(&twice)];
    want.sort();
    assert_eq!(got, want, "{all}");
    assert!(!got.contains(&bare.to_string()));
    let row = all["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == s(&review).as_str())
        .unwrap();
    assert_eq!(
        row["latestDocument"],
        json!({"id": review.document.to_string(), "code": review.code, "status": "review", "supplierName": "Pampa Norte S.R.L."})
    );
    assert_eq!(row["documentCount"], 1);
    assert_eq!(row["channel"], "Whatsapp");
    let row = all["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == s(&twice).as_str())
        .unwrap();
    assert_eq!(row["latestDocument"]["id"], newer.to_string());
    assert_eq!(row["latestDocument"]["code"], newer_code);
    assert_eq!(row["documentCount"], 2);

    only(&t, &format!("search={token}&view=review"), &[&review]).await;
    only(&t, &format!("search={token}&view=error"), &[&error]).await;
    only(
        &t,
        &format!("search={token}&view=approved"),
        &[&approved, &twice],
    )
    .await;
    only(&t, &format!("search={token}&view=exported"), &[&exported]).await;
    only(&t, &format!("search={token}&view=mine"), &[&approved]).await;
    only(&t, &format!("search={token}&channel=Web"), &[&approved]).await;
    only(&t, &format!("search={token}&estado=error"), &[&error]).await;
    only(
        &t,
        &format!("search={token}&proveedor=pampa"),
        &[&review, &approved],
    )
    .await;
    only(
        &t,
        &format!("search={token}&proveedor=pampa&channel=Whatsapp&estado=review"),
        &[&review],
    )
    .await;
    // A view that is a status and a different `estado` cannot both hold.
    only(&t, &format!("search={token}&view=review&estado=error"), &[]).await;
    // Search reaches the document code too.
    only(&t, &format!("search={}", error.code), &[&error]).await;

    // The counts are per view over the tenant's conversations with documents, by the latest
    // document: five came in; `approved` has two (one of them the twice-documented one).
    let after = counts(&t).await["arconte"].clone();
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
        [5, 1, 1, 2, 1, 1]
    );

    // Pages follow the console order (newest message); the cursor continues without repeating.
    let first = list(&t, &format!("search={token}&limit=3")).await;
    assert_eq!(first["conversations"].as_array().unwrap().len(), 3);
    let cursor = first["nextCursor"]
        .as_str()
        .expect("a next page")
        .to_string();
    let second = list(&t, &format!("search={token}&limit=3&cursor={cursor}")).await;
    assert_eq!(second["conversations"].as_array().unwrap().len(), 2);
    assert_eq!(second["nextCursor"], Value::Null);
    let mut paged = ids(&first);
    paged.extend(ids(&second));
    paged.sort();
    paged.dedup();
    assert_eq!(paged.len(), 5);

    // Without the scope a Sellium-licensed tenant keeps the whole console: the conversation
    // without documents shows, rows carry no Arconte members, the counts no `arconte` block, and
    // the Arconte-only filters are refused.
    let plain = get(
        ACME,
        &format!("{CHAT}/conversations?search={token}&limit=100"),
        &t,
    )
    .await
    .ok(200);
    assert!(ids(&plain).contains(&bare.to_string()));
    for row in plain["conversations"].as_array().unwrap() {
        assert!(row.get("latestDocument").is_none() && row.get("documentCount").is_none());
    }
    let plain_counts = get(ACME, &format!("{CHAT}/views/counts"), &t).await.ok(200);
    assert!(plain_counts.get("arconte").is_none(), "{plain_counts}");
    for q in ["view=review", "estado=error", "proveedor=x"] {
        let res = get(ACME, &format!("{CHAT}/conversations?{q}"), &t).await;
        let body = res.problem(400, "VALIDATION_ERROR");
        assert_eq!(
            body["errors"][0]["pointer"],
            format!("/{}", q.split('=').next().unwrap())
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_query_values_are_validation_errors_that_change_nothing() {
    let t = admin(ACME).await;
    for (query, pointer) in [
        ("view=todo", "/view"),
        ("estado=listo", "/estado"),
        ("channel=Fax", "/channel"),
        ("limit=0", "/limit"),
        ("limit=101", "/limit"),
        ("cursor=nope", "/cursor"),
        ("scope=sellium", "/scope"),
    ] {
        let res = get(
            ACME,
            &format!("{CHAT}/conversations?scope=arconte&{query}"),
            &t,
        )
        .await;
        let body = res.problem(400, "VALIDATION_ERROR");
        assert_eq!(body["errors"][0]["pointer"], pointer, "{query}: {body}");
    }
    let res = get(ACME, &format!("{CHAT}/views/counts?scope=x"), &t).await;
    res.problem(400, "VALIDATION_ERROR");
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
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_gates_are_the_licence_the_console_tools_and_for_the_cards_the_app() {
    let token = unique("gate");
    let c = conversation_with(ACME, &token, "Whatsapp", "review", "Gate S.A.", None).await;
    let list_path = format!("{CHAT}/conversations?scope=arconte");
    let docs_path = format!("{API}/conversations/{}/documents", c.conversation);
    assert_eq!(get(ACME, &list_path, "").await.status.as_u16(), 401);
    // The console asks its own tools, in Arconte mode too: read lists, send acts.
    let none = user_with(ACME, &["app.arconte:visible"]).await;
    get(ACME, &list_path, &none).await.problem(403, "FORBIDDEN");
    let reader = user_with(
        ACME,
        &["app.arconte:visible", "tool.chat-console-read:execute"],
    )
    .await;
    get(ACME, &list_path, &reader).await.ok(200);
    let take = format!("{CHAT}/conversations/{}/human-in-the-loop", c.conversation);
    api(
        Method::PUT,
        ACME,
        &take,
        Some(&reader),
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await
    .problem(403, "FORBIDDEN");
    // The thread's cards: the documents grant or the chat read tool, and the app.
    get(ACME, &docs_path, &none).await.problem(403, "FORBIDDEN");
    get(ACME, &docs_path, &reader).await.ok(200);
    let docs = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    get(ACME, &docs_path, &docs).await.ok(200);
    let no_app = user_with(ACME, &["tool.chat-console-read:execute"]).await;
    get(ACME, &docs_path, &no_app)
        .await
        .problem(403, "FORBIDDEN");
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
    let foreign_paths = [
        format!("{API}/conversations/{}/documents", foreign.conversation),
        format!("{CHAT}/conversations/{}", foreign.conversation),
        format!("{CHAT}/conversations/{}/messages", foreign.conversation),
    ];
    for path in &foreign_paths {
        get(ACME, path, &t)
            .await
            .problem(404, "CONVERSATION_NOT_FOUND");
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

/// Every console action on `conversation` as `token`: each works (`works`), or each answers 404
/// `CONVERSATION_NOT_FOUND`.
async fn act_on(token: &str, conversation: Uuid, me: Uuid, works: bool) {
    let c = format!("{CHAT}/conversations/{conversation}");
    let call = |method: Method, tail: &str, body: Option<Value>| {
        let path = format!("{c}{tail}");
        let token = token.to_string();
        async move { api(method, ACME, &path, Some(&token), body).await }
    };
    let now = chrono::Utc::now().to_rfc3339();
    let steps: Vec<(&str, Raw, u16)> = vec![
        ("get", call(Method::GET, "", None).await, 200),
        ("messages", call(Method::GET, "/messages", None).await, 200),
        (
            "take control",
            call(
                Method::PUT,
                "/human-in-the-loop",
                Some(json!({ "isHumanInTheLoop": true })),
            )
            .await,
            200,
        ),
        (
            "reply",
            call(
                Method::POST,
                "/messages",
                Some(json!({ "text": "Hola, ya revisamos tu factura" })),
            )
            .await,
            201,
        ),
        (
            "assign",
            call(
                Method::POST,
                "/assign",
                Some(json!({ "userId": me.to_string() })),
            )
            .await,
            200,
        ),
        (
            "folder",
            call(Method::PATCH, "/folder", Some(json!({ "folderId": null }))).await,
            200,
        ),
        (
            "display name",
            call(
                Method::PATCH,
                "/display-name",
                Some(json!({ "displayName": "Marcela G." })),
            )
            .await,
            200,
        ),
        (
            "read",
            call(Method::POST, "/read", Some(json!({ "upTo": now }))).await,
            200,
        ),
        (
            "return control",
            call(
                Method::PUT,
                "/human-in-the-loop",
                Some(json!({ "isHumanInTheLoop": false })),
            )
            .await,
            200,
        ),
    ];
    for (name, res, ok) in steps {
        if works {
            res.ok(ok);
        } else {
            let body = res.problem(404, "CONVERSATION_NOT_FOUND");
            assert_eq!(body["code"], "CONVERSATION_NOT_FOUND", "{name}");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_arconte_only_tenant_acts_only_on_conversations_with_documents() {
    without_modules(&["sellium-chat"], async {
        let t = admin(ACME).await;
        let me = sub(&t);
        let token = unique("only");
        let before = get(ACME, &format!("{CHAT}/views/counts"), &t).await.ok(200);
        let before_folders = get(ACME, &format!("{CHAT}/folders"), &t).await.ok(200);
        let bare = bare_conversation(ACME, &token).await;
        // The conversation without documents is invisible: lists, counts and folders do not move.
        let listed = get(
            ACME,
            &format!("{CHAT}/conversations?search={token}"),
            &t,
        )
        .await
        .ok(200);
        assert!(ids(&listed).is_empty(), "{listed}");
        let same = get(ACME, &format!("{CHAT}/views/counts"), &t).await.ok(200);
        assert_eq!(same["open"], before["open"]);
        assert_eq!(same["arconte"], before["arconte"]);
        let same_folders = get(ACME, &format!("{CHAT}/folders"), &t).await.ok(200);
        assert_eq!(same_folders["unfiledCount"], before_folders["unfiledCount"]);

        let with = conversation_with(ACME, &token, "Whatsapp", "review", "Solo S.A.", None).await;
        let listed = get(
            ACME,
            &format!("{CHAT}/conversations?search={token}"),
            &t,
        )
        .await
        .ok(200);
        assert_eq!(ids(&listed), vec![with.conversation.to_string()]);
        assert_eq!(listed["conversations"][0]["latestDocument"]["code"], with.code);
        let after = get(ACME, &format!("{CHAT}/views/counts"), &t).await.ok(200);
        assert_eq!(
            after["open"].as_i64().unwrap(),
            before["open"].as_i64().unwrap() + 1
        );
        assert_eq!(
            after["arconte"]["all"].as_i64().unwrap(),
            before["arconte"]["all"].as_i64().unwrap() + 1
        );
        let after_folders = get(ACME, &format!("{CHAT}/folders"), &t).await.ok(200);
        assert_eq!(
            after_folders["unfiledCount"].as_i64().unwrap(),
            before_folders["unfiledCount"].as_i64().unwrap() + 1
        );
        // The operators list works too (assign needs it).
        get(ACME, &format!("{CHAT}/operators"), &t).await.ok(200);

        // Reply, take and return control, assign, folder, name and read work on the one with a
        // document and answer 404 on the other; the failed ones changed nothing.
        act_on(&t, with.conversation, me, true).await;
        act_on(&t, bare, me, false).await;
        let pool = sql().await;
        let untouched: (bool, Option<Uuid>, Option<String>) = sqlx::query_as(
            "SELECT is_human_in_the_loop, assigned_user_id, display_name FROM console_conversations WHERE id = $1",
        )
        .bind(bare)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            untouched,
            (false, None, Some(format!("{token} sin documentos")))
        );
        let messages: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM console_messages WHERE conversation_id = $1",
        )
        .bind(bare)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(messages, 0);
        let replies: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM console_messages WHERE conversation_id = $1 AND is_human_message",
        )
        .bind(with.conversation)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(replies, 1);

        // The permissions are the console's: a reader cannot reply or take control.
        let reader = user_with(
            ACME,
            &["app.arconte:visible", "tool.chat-console-read:execute"],
        )
        .await;
        let c = format!("{CHAT}/conversations/{}", with.conversation);
        get(ACME, &c, &reader).await.ok(200);
        api(
            Method::POST,
            ACME,
            &format!("{c}/messages"),
            Some(&reader),
            Some(json!({ "text": "x" })),
        )
        .await
        .problem(403, "FORBIDDEN");
        api(
            Method::POST,
            ACME,
            &format!("{c}/assign"),
            Some(&reader),
            Some(json!({ "userId": null })),
        )
        .await
        .problem(403, "FORBIDDEN");
    })
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_tenant_with_neither_sellium_chat_nor_arconte_has_no_console() {
    without_modules(&["sellium-chat", "arconte"], async {
        let t = admin(ACME).await;
        for path in ["/conversations", "/views/counts", "/folders", "/operators"] {
            get(ACME, &format!("{CHAT}{path}"), &t)
                .await
                .problem(403, "MODULE_NOT_LICENSED");
        }
    })
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_sellium_only_tenant_keeps_every_conversation_and_action() {
    without_modules(&["arconte"], async {
        let t = admin(ACME).await;
        let me = sub(&t);
        let token = unique("sell");
        let bare = bare_conversation(ACME, &token).await;
        let listed = get(ACME, &format!("{CHAT}/conversations?search={token}"), &t)
            .await
            .ok(200);
        assert_eq!(ids(&listed), vec![bare.to_string()]);
        assert!(listed["conversations"][0].get("latestDocument").is_none());
        let counts = get(ACME, &format!("{CHAT}/views/counts"), &t).await.ok(200);
        assert!(counts.get("arconte").is_none(), "{counts}");
        act_on(&t, bare, me, true).await;
    })
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_hides_the_supplier_of_a_document_from_who_cannot_read_it() {
    let token = unique("fls");
    let a = conversation_with(
        ACME,
        &token,
        "Whatsapp",
        "review",
        "Reservado Uno S.A.",
        None,
    )
    .await;
    let b = conversation_with(ACME, &token, "Whatsapp", "review", "Otro Dos S.A.", None).await;
    let tools = ["app.arconte:visible", "tool.chat-console-read:execute"];
    let mut with_field = tools.to_vec();
    with_field.push("arconte_documents.supplierName:read");
    let sees = user_with(ACME, &with_field).await;
    let blind = user_with(ACME, &tools).await;

    let q = format!("search={token}");
    let seen = list(&sees, &q).await;
    let row = |l: &Value, f: &Fixture| -> Value {
        l["conversations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == f.conversation.to_string().as_str())
            .unwrap()["latestDocument"]
            .clone()
    };
    assert_eq!(row(&seen, &a)["supplierName"], "Reservado Uno S.A.");
    let hidden = list(&blind, &q).await;
    assert!(row(&hidden, &a)["supplierName"].is_null(), "{hidden}");
    assert_eq!(
        row(&hidden, &a)["code"],
        a.code,
        "the rest of the chip stays"
    );
    // The supplier filter finds by name only for who may read it; for the rest it is ignored.
    let by_name = format!("{q}&proveedor=reservado");
    assert_eq!(
        ids(&list(&sees, &by_name).await),
        vec![a.conversation.to_string()]
    );
    let mut all = ids(&list(&blind, &by_name).await);
    all.sort();
    let mut want = vec![a.conversation.to_string(), b.conversation.to_string()];
    want.sort();
    assert_eq!(all, want, "the filter on a hidden field reveals nothing");
    // The detail of one conversation and the thread's cards answer the same way.
    let one = get(
        ACME,
        &format!("{CHAT}/conversations/{}", a.conversation),
        &blind,
    )
    .await
    .ok(200);
    assert!(one["latestDocument"]["supplierName"].is_null(), "{one}");
}
