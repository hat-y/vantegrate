//! Human confirmation (T6, S4, S7): a write tool only proposes; the owner's confirm runs it once,
//! as the owner, with the stored payload, and leaves an audit row.

use super::*;

const AI: &str = "/api/v1/ai";
const APPROVER: [&str; 4] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "tool.arconte_approve:execute",
    "tool.vantios-arconte-approve:execute",
];

fn grants(g: &[&str]) -> Vec<String> {
    g.iter().map(|s| (*s).to_string()).collect()
}

/// A document in `review`, returned as `(id, code)`.
pub(crate) async fn review_doc(supplier: &str) -> (Uuid, String) {
    let id = Uuid::now_v7();
    let code: String = sqlx::query_scalar(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, supplier_name, \
           document_number, validation, alert_count, human_touched, created_at, document_type, \
           letter, point_of_sale, supplier_tax_id, issue_date, due_date, currency, payment_terms, \
           net_amount, non_taxed_amount, vat_amount, perceptions_amount, total_amount, cae, \
           cae_due_date) \
         SELECT $1, t.id, 'review', 'upload', $2, $3, '[]'::jsonb, 0, false, now(), \
           'Factura', 'A', '0004', '30-71234567-8', DATE '2026-06-18', DATE '2026-07-18', 'ARS', \
           'Contado', 340000, 0, 71400, 1100, 412500.00, '70123456789012', DATE '2026-06-28' \
         FROM tenants t WHERE t.slug = 'acme' RETURNING code",
    )
    .bind(id)
    .bind(supplier)
    .bind(Uuid::now_v7().simple().to_string()[20..].to_string())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    (id, code)
}

async fn doc_status(id: Uuid) -> (String, Option<Uuid>) {
    sqlx::query_as("SELECT status, approved_by FROM arconte_documents WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// `setup_audit_trail` rows about this document.
async fn audit_rows(id: Uuid) -> Vec<(String, Value)> {
    sqlx::query_as(
        "SELECT action, after FROM setup_audit_trail WHERE target_type = 'arconte_document' \
         AND target_key = $1",
    )
    .bind(id.to_string())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn pending_row(id: &str) -> (String, String, Value, String, String, i64) {
    sqlx::query_as(
        "SELECT status, tool_name, payload, title, summary, \
                EXTRACT(EPOCH FROM expires_at - created_at)::bigint \
         FROM ai_pending_actions WHERE id = $1",
    )
    .bind(Uuid::parse_str(id).unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn messages(thread: &str, token: &str) -> Vec<(String, String)> {
    let res = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}"),
        Some(token),
        None,
    )
    .await;
    res.assert_status(200);
    res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            (
                m["role"].as_str().unwrap().to_string(),
                m["content"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

struct Proposal {
    thread: String,
    action: String,
    events: Vec<Ev>,
}

/// Runs a turn in which the model asks to approve `doc`.
async fn propose(token: &str, doc: Uuid) -> Proposal {
    // Settings left by earlier suites on the same database (e.g. a committed budget of 0 with
    // "pause") must not turn the proposal turn into a 429; actions are granted by permission sets now.
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let text = format!("[[S:approve|{doc}]] aprobá ese documento");
    let mut res = post_run(&base_url, ACME, token, &thread, &text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let action = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .map(|e| e.data["pending_action_id"].as_str().unwrap().to_string())
        .unwrap_or_default();
    Proposal {
        thread,
        action,
        events,
    }
}

async fn decide(token: &str, action: &str, verb: &str, body: Option<Value>) -> Res {
    call(
        Method::POST,
        ACME,
        &format!("{AI}/actions/{action}/{verb}"),
        Some(token),
        body,
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_write_tool_is_offered_only_with_the_action_grant_and_the_write_capability() {
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let offered = |token: String| {
        let base_url = base_url.clone();
        async move {
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res =
                post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
            read_events(&mut res, |_| false).await;
            stub::since(before)[0].tools()
        }
    };
    let reader =
        offered(user_with(&grants(&["app.arconte:visible", "arconte_documents:read"])).await).await;
    assert!(reader.contains(&"arconte.list_docs".to_string()));
    assert!(
        !reader.contains(&"arconte.approve_doc".to_string()),
        "{reader:?}"
    );
    let only_approve = offered(user_with(&grants(&["tool.arconte_approve:execute"])).await).await;
    assert!(!only_approve.contains(&"arconte.approve_doc".to_string()));
    // The screen capability without the action's own grant is not enough...
    let no_grant = offered(
        user_with(&grants(&[
            "app.arconte:visible",
            "arconte_documents:read",
            "tool.arconte_approve:execute",
        ]))
        .await,
    )
    .await;
    assert!(
        !no_grant.contains(&"arconte.approve_doc".to_string()),
        "{no_grant:?}"
    );
    // ...and neither is the action's grant without the screen capability.
    let no_screen = offered(
        user_with(&grants(&[
            "app.arconte:visible",
            "arconte_documents:read",
            "tool.vantios-arconte-approve:execute",
        ]))
        .await,
    )
    .await;
    assert!(
        !no_screen.contains(&"arconte.approve_doc".to_string()),
        "{no_screen:?}"
    );
    let approver = offered(user_with(&grants(&APPROVER)).await).await;
    assert!(
        approver.contains(&"arconte.approve_doc".to_string()),
        "{approver:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_model_calling_a_write_tool_stores_a_pending_action_and_changes_nothing() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, code) = review_doc("Norte Logística S.A.").await;
    let before = stub::count();
    let p = propose(&token, doc).await;
    let names: Vec<&str> = p.events.iter().map(|e| e.event.as_str()).collect();
    assert_eq!(
        names,
        [
            "TOOL_CALL_START",
            "TOOL_CALL_RESULT",
            "ACTION_CONFIRM_REQUIRED",
            "TEXT_MESSAGE_DELTA",
            "RUN_FINISHED"
        ],
        "{names:?}"
    );
    let ask = &p.events[2].data;
    assert_eq!(ask["tool"], "arconte.approve_doc");
    assert_eq!(ask["title"], format!("Aprobar {code}"));
    assert_eq!(ask["summary"], "Norte Logística S.A. · $ 412.500,00");
    assert_eq!(p.events[1].data["status"], "ok");

    let (status, tool, payload, title, summary, ttl) = pending_row(&p.action).await;
    assert_eq!(
        (status.as_str(), tool.as_str()),
        ("pending", "arconte.approve_doc")
    );
    assert_eq!(payload, json!({"id": doc.to_string()}));
    assert_eq!(title, format!("Aprobar {code}"));
    assert_eq!(summary, "Norte Logística S.A. · $ 412.500,00");
    assert_eq!(ttl, 15 * 60);

    assert_eq!(doc_status(doc).await, ("review".to_string(), None));
    assert!(audit_rows(doc).await.is_empty());
    let calls = stub::since(before);
    assert_eq!(calls.len(), 2);
    assert!(
        calls[1].tools().is_empty(),
        "the model only gets to tell the person"
    );
    assert!(calls[1].tool_results()[0].contains("NO se ejecutó"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_owner_confirms_once_and_the_approval_is_audited_as_coming_from_vantios() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, code) = review_doc("Norte Logística S.A.").await;
    let p = propose(&token, doc).await;

    let done = decide(&token, &p.action, "confirm", None).await;
    done.assert_status(200);
    assert_eq!(done.body["status"], "confirmed");
    assert_eq!(
        done.body["resultSummary"],
        format!("Documento {code} aprobado.")
    );
    let (status, approver) = doc_status(doc).await;
    assert_eq!(status, "approved");
    assert_eq!(approver, Some(sub(&token)));
    let audit = audit_rows(doc).await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(audit[0].0, "approve_document");
    assert_eq!(audit[0].1["initiatedFrom"], "vantios");
    assert_eq!(audit[0].1["pendingActionId"], p.action);
    assert_eq!(pending_row(&p.action).await.0, "confirmed");
    let history = messages(&p.thread, &token).await;
    let last = history.last().unwrap();
    assert_eq!(last.0, "assistant");
    assert!(last.1.starts_with("Aprobado por Ana Vos · "), "{last:?}");
    assert_eq!(last.1.len(), "Aprobado por Ana Vos · 00:00".len());

    // Once: the second confirm (and a reject after it) are conflicts and change nothing.
    for verb in ["confirm", "reject"] {
        let again = decide(&token, &p.action, verb, None).await;
        assert_eq!(again.status, 409, "{verb}: {}", again.body);
        assert_eq!(again.body["code"], "AI_ACTION_NOT_PENDING");
    }
    assert_eq!(audit_rows(doc).await.len(), 1);
    assert_eq!(messages(&p.thread, &token).await.len(), history.len());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn another_user_and_an_unknown_id_get_404_and_nothing_runs() {
    let owner = user_with(&grants(&APPROVER)).await;
    let other = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Proveedor ajeno").await;
    let p = propose(&owner, doc).await;
    for verb in ["confirm", "reject"] {
        let res = decide(&other, &p.action, verb, None).await;
        assert_eq!(res.status, 404, "{verb}: {}", res.body);
    }
    let unknown = decide(&owner, &Uuid::now_v7().to_string(), "confirm", None).await;
    assert_eq!(unknown.status, 404);
    assert_eq!(pending_row(&p.action).await.0, "pending");
    assert_eq!(doc_status(doc).await.0, "review");
    assert!(audit_rows(doc).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_expired_action_is_a_conflict_and_does_not_run() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Proveedor vencido").await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let id = Uuid::now_v7();
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_pending_actions (id, tenant_id, thread_id, user_id, tool_name, payload, \
           title, summary, expires_at) \
         SELECT $1, t.tenant_id, t.id, t.user_id, 'arconte.approve_doc', $3::text::jsonb, \
           'Aprobar', '', now() - interval '1 minute' FROM ai_threads t WHERE t.id = $2",
    )
    .bind(id)
    .bind(Uuid::parse_str(&thread).unwrap())
    .bind(json!({"id": doc.to_string()}).to_string())
    .execute(&pool)
    .await
    .unwrap();
    let res = decide(&token, &id.to_string(), "confirm", None).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(doc_status(doc).await.0, "review");
    assert!(audit_rows(doc).await.is_empty());
    assert_eq!(pending_row(&id.to_string()).await.0, "expired");
    assert_eq!(
        decide(&token, &id.to_string(), "reject", None).await.status,
        409
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_capability_revoked_after_the_proposal_blocks_the_confirmation() {
    let admin_token = admin().await;
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Proveedor revocado").await;
    let p = propose(&token, doc).await;
    // Take every permission set away from the user.
    let user = sub(&token);
    let sets = sqlx::query_scalar::<_, String>(
        "SELECT ps.key FROM user_permission_sets ups \
         JOIN permission_sets ps ON ps.id = ups.permission_set_id WHERE ups.user_id = $1",
    )
    .bind(user)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert!(!sets.is_empty());
    for key in sets {
        let res = call(
            Method::DELETE,
            ACME,
            &format!("/api/v1/users/{user}/permission-sets/{key}"),
            Some(&admin_token),
            None,
        )
        .await;
        assert_eq!(res.status, 204, "{}", res.body);
    }
    let res = decide(&token, &p.action, "confirm", None).await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert_eq!(doc_status(doc).await.0, "review");
    assert!(audit_rows(doc).await.is_empty());
    assert_eq!(
        pending_row(&p.action).await.0,
        "pending",
        "the refused confirmation decided nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn rejecting_leaves_the_record_unchanged_and_a_client_body_cannot_redirect_the_action() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Proveedor rechazado").await;
    let p = propose(&token, doc).await;
    let res = decide(&token, &p.action, "reject", None).await;
    res.assert_status(200);
    assert_eq!(res.body["status"], "rejected");
    assert_eq!(doc_status(doc).await.0, "review");
    assert!(audit_rows(doc).await.is_empty());
    assert_eq!(pending_row(&p.action).await.0, "rejected");
    let last = messages(&p.thread, &token).await.pop().unwrap();
    assert_eq!(last, ("assistant".to_string(), "Cancelado".to_string()));
    assert_eq!(decide(&token, &p.action, "confirm", None).await.status, 409);
    assert_eq!(doc_status(doc).await.0, "review");

    // A confirm that carries a different document (or tool) in its body is not obeyed.
    let (stored, _) = review_doc("Proveedor guardado").await;
    let (other, _) = review_doc("Proveedor ajeno al pedido").await;
    let p = propose(&token, stored).await;
    let res = decide(
        &token,
        &p.action,
        "confirm",
        Some(json!({"id": other.to_string(), "payload": {"id": other.to_string()}, "tool": "x"})),
    )
    .await;
    res.assert_status(200);
    assert_eq!(doc_status(stored).await.0, "approved");
    assert_eq!(doc_status(other).await.0, "review");
    assert!(audit_rows(other).await.is_empty());
}

/// Nothing a refused confirmation may change: the action, the document and the audit stay as they
/// were, and no assistant message is added.
async fn assert_untouched(
    p: &Proposal,
    token: &str,
    doc: Uuid,
    status: &str,
    messages_before: usize,
) {
    assert_eq!(pending_row(&p.action).await.0, "pending");
    assert_eq!(doc_status(doc).await.0, status);
    assert!(audit_rows(doc).await.is_empty());
    assert_eq!(messages(&p.thread, token).await.len(), messages_before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn two_simultaneous_confirms_approve_once_with_one_audit_row() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Proveedor simultáneo").await;
    let p = propose(&token, doc).await;
    let (a, b) = tokio::join!(
        decide(&token, &p.action, "confirm", None),
        decide(&token, &p.action, "confirm", None)
    );
    let mut statuses = [a.status.as_u16(), b.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409], "{} / {}", a.body, b.body);
    let loser = if a.status == 409 { &a } else { &b };
    assert_eq!(loser.body["code"], "AI_ACTION_NOT_PENDING");
    assert_eq!(doc_status(doc).await.0, "approved");
    assert_eq!(audit_rows(doc).await.len(), 1);
    let approved_messages = messages(&p.thread, &token)
        .await
        .iter()
        .filter(|(_, c)| c.starts_with("Aprobado por"))
        .count();
    assert_eq!(approved_messages, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_document_that_changed_after_the_proposal_blocks_the_confirmation() {
    let token = user_with(&grants(&APPROVER)).await;
    let pool = sql().await;

    // Already approved by somebody else.
    let (doc, _) = review_doc("Proveedor ya aprobado").await;
    let p = propose(&token, doc).await;
    let before = messages(&p.thread, &token).await.len();
    sqlx::query("UPDATE arconte_documents SET status = 'approved' WHERE id = $1")
        .bind(doc)
        .execute(&pool)
        .await
        .unwrap();
    let res = decide(&token, &p.action, "confirm", None).await;
    res.assert_status(409);
    assert_eq!(res.body["code"], "ARCONTE_INVALID_STATE");
    assert_untouched(&p, &token, doc, "approved", before).await;

    // Validation errors appeared.
    let (doc, _) = review_doc("Proveedor con errores").await;
    let p = propose(&token, doc).await;
    let before = messages(&p.thread, &token).await.len();
    sqlx::query(
        "UPDATE arconte_documents SET validation = '[{\"code\":\"TOTALS\",\"severity\":\"ERROR\"}]'::jsonb \
         WHERE id = $1",
    )
    .bind(doc)
    .execute(&pool)
    .await
    .unwrap();
    let res = decide(&token, &p.action, "confirm", None).await;
    res.assert_status(409);
    assert_eq!(res.body["code"], "ARCONTE_VALIDATION_ERRORS");
    assert_untouched(&p, &token, doc, "review", before).await;

    // Deleted.
    let (doc, _) = review_doc("Proveedor borrado").await;
    let p = propose(&token, doc).await;
    let before = messages(&p.thread, &token).await.len();
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = $1")
        .bind(doc)
        .execute(&pool)
        .await
        .unwrap();
    let res = decide(&token, &p.action, "confirm", None).await;
    res.assert_status(404);
    assert_eq!(res.body["code"], "ARCONTE_DOCUMENT_NOT_FOUND");
    assert_untouched(&p, &token, doc, "review", before).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn pending_actions_list_the_own_live_ones_newest_first() {
    let token = user_with(&grants(&APPROVER)).await;
    let other = user_with(&grants(&APPROVER)).await;
    let list = |t: String| async move {
        let res = decide_list(&t).await;
        res.assert_status(200);
        res.body.as_array().unwrap().clone()
    };
    assert!(list(token.clone()).await.is_empty());
    let (d1, _) = review_doc("Primero").await;
    let (d2, c2) = review_doc("Segundo").await;
    let (d3, _) = review_doc("Ajeno").await;
    let first = propose(&token, d1).await;
    let second = propose(&token, d2).await;
    let _theirs = propose(&other, d3).await;
    let ids: Vec<String> = list(token.clone())
        .await
        .iter()
        .map(|a| a["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, [second.action.clone(), first.action.clone()]);
    let shown = &list(token.clone()).await[0];
    assert_eq!(shown["title"], format!("Aprobar {c2}"));
    assert_eq!(shown["tool"], "arconte.approve_doc");
    assert_eq!(shown["status"], "pending");
    // Decided and expired ones are gone.
    decide(&token, &first.action, "reject", None)
        .await
        .assert_status(200);
    // An expired one (inserted already past its time: a stored action never changes its deadline).
    sqlx::query(
        "INSERT INTO ai_pending_actions (id, tenant_id, thread_id, user_id, tool_name, payload, \
           title, summary, expires_at) \
         SELECT $1, t.tenant_id, t.id, t.user_id, 'arconte.approve_doc', '{}'::jsonb, \
           'Vencida', '', now() - interval '1 minute' FROM ai_threads t WHERE t.id = $2",
    )
    .bind(Uuid::now_v7())
    .bind(Uuid::parse_str(&second.thread).unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    let still: Vec<String> = list(token.clone())
        .await
        .iter()
        .map(|a| a["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(still, std::slice::from_ref(&second.action));
    decide(&token, &second.action, "reject", None)
        .await
        .assert_status(200);
    assert!(list(token.clone()).await.is_empty());
    // The gate is the VantiosUser one.
    let none = user_with_exact(&grants(&["arconte_documents:read"])).await;
    assert_eq!(decide_list(&none).await.status, 403);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_pending_action_of_a_deleted_thread_is_not_listed() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Hilo borrado").await;
    let p = propose(&token, doc).await;
    let listed = |res: Res| -> Vec<String> {
        res.assert_status(200);
        res.body
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["id"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(
        listed(decide_list(&token).await),
        std::slice::from_ref(&p.action)
    );
    sqlx::query("UPDATE ai_threads SET deleted_at = now() WHERE id = $1")
        .bind(Uuid::parse_str(&p.thread).unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    assert!(listed(decide_list(&token).await).is_empty());
}

async fn decide_list(token: &str) -> Res {
    call(
        Method::GET,
        ACME,
        &format!("{AI}/actions/pending"),
        Some(token),
        None,
    )
    .await
}

// ---- arconte.edit_fields (S6, S7): Vanti corrects document fields only after the owner confirms ----

const EDITOR: [&str; 5] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "arconte_documents:edit",
    "tool.vantios-arconte-edit-fields:execute",
    "tool.arconte_approve:execute",
];

/// Everything `user_with(&EDITOR)` holds, minus the `:edit` of the named document fields.
fn editor_grants_without_edit(fields: &[&str]) -> Vec<String> {
    let mut all = vec![USE.to_string()];
    all.extend(READ_GRANTS.iter().map(|g| (*g).to_string()));
    all.extend(arconte_fields::with_field_grants(&grants(&EDITOR)));
    all.retain(|g| {
        !fields
            .iter()
            .any(|f| g == &format!("arconte_documents.{f}:edit"))
    });
    all
}

/// `(supplier_name, total_amount, corrected_fields, updated_at)` of a document, as stored.
async fn doc_fields(id: Uuid) -> (Option<String>, Option<String>, Vec<String>, String) {
    sqlx::query_as(
        "SELECT supplier_name, total_amount::text, corrected_fields, updated_at::text \
         FROM arconte_documents WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn line_count(id: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM arconte_document_lines WHERE document_id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn pending_count(user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM ai_pending_actions WHERE user_id = $1")
        .bind(user)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// A turn in which the model proposes `arconte.edit_fields` with `args`.
async fn propose_edit(token: &str, args: &Value) -> Proposal {
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let text = format!("[[S:tool|arconte.edit_fields|{args}]] corregí ese documento");
    let mut res = post_run(&base_url, ACME, token, &thread, &text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let action = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .map(|e| e.data["pending_action_id"].as_str().unwrap().to_string())
        .unwrap_or_default();
    Proposal {
        thread,
        action,
        events,
    }
}

fn fix(doc: Uuid) -> Value {
    json!({"id": doc, "fields": {"supplierName": "Nuevo Proveedor S.R.L.", "totalAmount": "500000.00"}})
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_is_offered_only_with_its_own_grant_and_the_edit_capability() {
    let tool = "arconte.edit_fields".to_string();
    let editor = user_with(&grants(&EDITOR)).await;
    assert!(writes::offered(&editor).await.contains(&tool));
    // The object capability and the field grants without the action's grant: not offered.
    let no_grant = user_with(&grants(&[
        "app.arconte:visible",
        "arconte_documents:read",
        "arconte_documents:edit",
    ]))
    .await;
    assert!(!writes::offered(&no_grant).await.contains(&tool));
    // The action's grant without the screen capability: not offered.
    let no_edit = user_with(&grants(&[
        "app.arconte:visible",
        "arconte_documents:read",
        "tool.vantios-arconte-edit-fields:execute",
    ]))
    .await;
    assert!(!writes::offered(&no_edit).await.contains(&tool));

    // A model that calls it anyway for somebody without the grant stores nothing and changes nothing.
    let (doc, _) = review_doc("Proveedor sin permiso").await;
    let before = doc_fields(doc).await;
    let p = propose_edit(&no_grant, &fix(doc)).await;
    assert!(p.action.is_empty(), "{:?}", p.events);
    assert_eq!(p.events[1].data["status"], "error");
    assert_eq!(pending_count(sub(&no_grant)).await, 0);
    assert_eq!(doc_fields(doc).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_proposes_old_to_new_changes_nothing_and_applies_once_on_confirm() {
    let token = user_with(&grants(&EDITOR)).await;
    let (doc, code) = review_doc("Norte Logística S.A.").await;
    let before = doc_fields(doc).await;
    let calls = stub::count();
    let p = propose_edit(&token, &fix(doc)).await;
    let names: Vec<&str> = p.events.iter().map(|e| e.event.as_str()).collect();
    assert_eq!(
        names,
        [
            "TOOL_CALL_START",
            "TOOL_CALL_RESULT",
            "ACTION_CONFIRM_REQUIRED",
            "TEXT_MESSAGE_DELTA",
            "RUN_FINISHED"
        ],
        "{names:?}"
    );
    let ask = &p.events[2].data;
    assert_eq!(ask["tool"], "arconte.edit_fields");
    assert_eq!(ask["title"], format!("Corregir {code}"));
    let card = "Proveedor: Norte Logística S.A. → Nuevo Proveedor S.R.L. · Total: 412500 → 500000";
    assert_eq!(ask["summary"], card);
    let (status, tool, payload, title, summary, ttl) = pending_row(&p.action).await;
    assert_eq!(
        (status.as_str(), tool.as_str()),
        ("pending", "arconte.edit_fields")
    );
    assert_eq!(title, format!("Corregir {code}"));
    assert_eq!(summary, card);
    assert_eq!(ttl, 15 * 60);
    assert_eq!(payload["id"], doc.to_string());
    // A proposal changes nothing and leaves no trace on the document.
    assert_eq!(doc_fields(doc).await, before);
    assert!(audit_rows(doc).await.is_empty());
    // The model hears that nothing ran, not the values.
    assert!(stub::since(calls)[1].tool_results()[0].contains("NO se ejecutó"));

    let done = decide(&token, &p.action, "confirm", None).await;
    done.assert_status(200);
    assert_eq!(done.body["status"], "confirmed");
    assert_eq!(
        done.body["resultSummary"],
        format!("Documento {code} corregido.")
    );
    let (name, total, corrected, updated) = doc_fields(doc).await;
    assert_eq!(name.as_deref(), Some("Nuevo Proveedor S.R.L."));
    assert!(
        total.as_deref().is_some_and(|t| t.starts_with("500000")),
        "{total:?}"
    );
    assert!(
        corrected.contains(&"supplierName".to_string()),
        "{corrected:?}"
    );
    assert!(
        corrected.contains(&"totalAmount".to_string()),
        "{corrected:?}"
    );
    assert_eq!(doc_status(doc).await.0, "review");
    assert_ne!(updated, before.3);
    let audit = audit_rows(doc).await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(audit[0].0, "edit_document_fields");
    assert_eq!(audit[0].1["initiatedFrom"], "vantios");
    assert_eq!(audit[0].1["pendingActionId"], p.action);
    assert_eq!(
        audit[0].1["fields"],
        json!(["supplierName", "totalAmount"]),
        "the audit names the fields"
    );
    assert!(
        !audit[0].1.to_string().contains("Nuevo Proveedor"),
        "and never their values: {}",
        audit[0].1
    );
    let history = messages(&p.thread, &token).await;
    let last = history.last().unwrap();
    assert!(
        last.1
            .starts_with(&format!("Corregir {code} · confirmado por Ana Vos · ")),
        "{last:?}"
    );

    // Once: a second confirm is a conflict and writes nothing more.
    let again = decide(&token, &p.action, "confirm", None).await;
    assert_eq!(again.status, 409, "{}", again.body);
    assert_eq!(again.body["code"], "AI_ACTION_NOT_PENDING");
    assert_eq!(doc_fields(doc).await.3, updated);
    assert_eq!(audit_rows(doc).await.len(), 1);
    assert_eq!(messages(&p.thread, &token).await.len(), history.len());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_replaces_the_lines_only_for_somebody_who_may_edit_them() {
    let (doc, code) = review_doc("Proveedor con renglones").await;
    let lines = json!([
        {"description": "Resma A4", "quantity": "10", "unitPrice": "100.50", "amount": "1005.00"},
        {"description": "Toner", "quantity": "2", "unitPrice": "900", "amount": "1800"}
    ]);
    let args = json!({"id": doc, "lines": lines});

    let no_lines = user_with_exact(&editor_grants_without_edit(&["lines"])).await;
    let p = propose_edit(&no_lines, &args).await;
    assert!(p.action.is_empty(), "{:?}", p.events);
    assert!(
        p.events[1].data["summary"]
            .as_str()
            .unwrap()
            .contains("/lines"),
        "{:?}",
        p.events[1].data
    );
    assert_eq!(line_count(doc).await, 0);

    let token = user_with(&grants(&EDITOR)).await;
    let p = propose_edit(&token, &args).await;
    assert_eq!(
        p.events[2].data["summary"],
        "Renglones: 0 renglones → 2 renglones"
    );
    assert_eq!(line_count(doc).await, 0, "a proposal writes nothing");
    decide(&token, &p.action, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(line_count(doc).await, 2);
    assert_eq!(
        doc_fields(doc).await.2,
        vec!["lines".to_string()],
        "{code}: a lines-only correction leaves its trace"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_refuses_at_the_proposal_what_the_screen_would_refuse() {
    let token = user_with(&grants(&EDITOR)).await;
    let me = sub(&token);
    let (doc, _) = review_doc("Proveedor intacto").await;
    let before = doc_fields(doc).await;
    let refused = |p: &Proposal| {
        assert!(p.action.is_empty(), "{:?}", p.events);
        assert_eq!(
            p.events[1].data["status"], "error",
            "{:?}",
            p.events[1].data
        );
        p.events[1].data["summary"].as_str().unwrap().to_string()
    };

    // Values the PATCH parser rejects, an unknown field, nothing to change, an empty call.
    let p = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"totalAmount": "abc"}}),
    )
    .await;
    assert!(
        refused(&p).contains("/totalAmount: Importe inválido"),
        "bad money"
    );
    let p = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"issueDate": "18/06/2026"}}),
    )
    .await;
    assert!(
        refused(&p).contains("/issueDate: Fecha inválida"),
        "bad date"
    );
    let p = propose_edit(&token, &json!({"id": doc, "fields": {"nope": "x"}})).await;
    assert!(refused(&p).contains("/nope"), "unknown field");
    let p = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"supplierName": "Proveedor intacto"}}),
    )
    .await;
    assert_eq!(refused(&p), "No hay cambios para aplicar en ese documento.");
    let p = propose_edit(&token, &json!({"id": doc})).await;
    assert_eq!(refused(&p), "Indicá al menos un campo en `fields`.");
    let p = propose_edit(
        &token,
        &json!({"id": Uuid::now_v7(), "fields": {"cae": "1"}}),
    )
    .await;
    refused(&p);

    // A document that is no longer editable (the screen answers 409 to the same PATCH).
    let (approved, _) = review_doc("Proveedor aprobado").await;
    sqlx::query("UPDATE arconte_documents SET status = 'approved' WHERE id = $1")
        .bind(approved)
        .execute(&sql().await)
        .await
        .unwrap();
    let p = propose_edit(&token, &fix(approved)).await;
    assert_eq!(
        refused(&p),
        "El documento está aprobado y no se puede modificar."
    );

    assert_eq!(pending_count(me).await, 0, "nothing was stored");
    assert_eq!(doc_fields(doc).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_never_proposes_a_field_the_person_cannot_edit() {
    // `totalAmount` is readable but not editable; `supplierName` is hidden altogether.
    let mut grants_list = editor_grants_without_edit(&["totalAmount", "supplierName"]);
    grants_list.retain(|g| g != "arconte_documents.supplierName:read");
    let token = user_with_exact(&grants_list).await;
    let me = sub(&token);
    let (doc, _) = review_doc("Proveedor reservado").await;
    let before = doc_fields(doc).await;

    for (fields, pointer) in [
        (json!({"totalAmount": "1"}), "/totalAmount"),
        (json!({"supplierName": "X"}), "/supplierName"),
        // One denied field refuses the whole proposal, whatever else is allowed.
        (json!({"cae": "99", "totalAmount": "1"}), "/totalAmount"),
    ] {
        let p = propose_edit(&token, &json!({"id": doc, "fields": fields})).await;
        assert!(p.action.is_empty(), "{fields}: {:?}", p.events);
        let summary = p.events[1].data["summary"].as_str().unwrap();
        assert!(summary.contains(pointer), "{fields}: {summary}");
        assert!(
            !summary.contains("Proveedor reservado") && !summary.contains("412500"),
            "the refusal carries no value of the document: {summary}"
        );
    }
    assert_eq!(pending_count(me).await, 0);
    assert_eq!(doc_fields(doc).await, before);

    // A hidden field is refused the same with its stored value as with another one: no oracle.
    let refusal = |p: &Proposal| p.events[1].data["summary"].as_str().unwrap().to_string();
    let same = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"supplierName": "Proveedor reservado"}}),
    )
    .await;
    let other = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"supplierName": "Otro"}}),
    )
    .await;
    assert!(same.action.is_empty() && other.action.is_empty());
    assert!(
        refusal(&same).contains("/supplierName"),
        "{}",
        refusal(&same)
    );
    assert_eq!(refusal(&same), refusal(&other));
    assert_eq!(pending_count(me).await, 0);

    // What the person may edit works, and its card shows nothing else of the document.
    let p = propose_edit(
        &token,
        &json!({"id": doc, "fields": {"cae": "99999999999999"}}),
    )
    .await;
    assert!(!p.action.is_empty(), "{:?}", p.events);
    let card = p.events[2].data["summary"].as_str().unwrap();
    assert_eq!(card, "CAE: 70123456789012 → 99999999999999");
    assert!(!card.contains("Proveedor reservado") && !card.contains("412500"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_asks_the_grants_again_at_the_confirmation() {
    let token = user_with(&grants(&EDITOR)).await;
    let (doc, _) = review_doc("Proveedor revocado").await;
    let before = doc_fields(doc).await;
    let p = propose_edit(&token, &fix(doc)).await;
    let history = messages(&p.thread, &token).await.len();
    let untouched = |why: &'static str| {
        let (thread, action, token) = (p.thread.clone(), p.action.clone(), token.clone());
        let before = before.clone();
        async move {
            assert_eq!(doc_fields(doc).await, before, "{why}");
            assert!(audit_rows(doc).await.is_empty(), "{why}");
            assert_eq!(pending_row(&action).await.0, "pending", "{why}");
            assert_eq!(messages(&thread, &token).await.len(), history, "{why}");
        }
    };

    // The `:edit` of one of the two fields is revoked: the whole confirmation is refused.
    set_grants_exact(&token, &editor_grants_without_edit(&["totalAmount"])).await;
    let res = decide(&token, &p.action, "confirm", None).await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert_eq!(res.body["code"], "FIELD_PERMISSION");
    assert_eq!(res.body["errors"][0]["pointer"], "/totalAmount");
    untouched("field edit revoked").await;

    // The action's own grant is revoked.
    let mut no_tool = editor_grants_without_edit(&[]);
    no_tool.retain(|g| g != "tool.vantios-arconte-edit-fields:execute");
    set_grants_exact(&token, &no_tool).await;
    let res = decide(&token, &p.action, "confirm", None).await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert_eq!(res.body["code"], "AI_ACTION_NOT_GRANTED");
    untouched("tool grant revoked").await;

    // The object capability is revoked (the field grants alone are not enough).
    let mut no_object = editor_grants_without_edit(&[]);
    no_object.retain(|g| g != "arconte_documents:edit");
    set_grants_exact(&token, &no_object).await;
    let res = decide(&token, &p.action, "confirm", None).await;
    assert_eq!(res.status, 403, "{}", res.body);
    untouched("object capability revoked").await;

    // Everything back: the same card runs.
    set_grants_exact(&token, &editor_grants_without_edit(&[])).await;
    decide(&token, &p.action, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(
        doc_fields(doc).await.0.as_deref(),
        Some("Nuevo Proveedor S.R.L.")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_refuses_a_document_that_changed_after_the_proposal() {
    let token = user_with(&grants(&EDITOR)).await;
    let pool = sql().await;
    for (why, change, status, code) in [
        (
            "a value changed (even by a write that does not touch updated_at)",
            "UPDATE arconte_documents SET supplier_name = 'Otro nombre' WHERE id = $1",
            409,
            "ARCONTE_DOCUMENT_CHANGED",
        ),
        (
            "somebody touched the document",
            "UPDATE arconte_documents SET updated_at = clock_timestamp(), human_touched = true \
             WHERE id = $1",
            409,
            "ARCONTE_DOCUMENT_CHANGED",
        ),
        (
            "it was approved meanwhile",
            "UPDATE arconte_documents SET status = 'approved' WHERE id = $1",
            409,
            "ARCONTE_INVALID_STATE",
        ),
        (
            "it was deleted meanwhile",
            "UPDATE arconte_documents SET deleted_at = now() WHERE id = $1",
            404,
            "ARCONTE_DOCUMENT_NOT_FOUND",
        ),
    ] {
        let (doc, _) = review_doc("Proveedor cambiante").await;
        let p = propose_edit(&token, &fix(doc)).await;
        assert!(!p.action.is_empty(), "{why}: {:?}", p.events);
        let history = messages(&p.thread, &token).await.len();
        sqlx::query(change).bind(doc).execute(&pool).await.unwrap();
        let moved = doc_fields(doc).await;
        let res = decide(&token, &p.action, "confirm", None).await;
        assert_eq!(res.status, status, "{why}: {}", res.body);
        assert_eq!(res.body["code"], code, "{why}");
        assert_eq!(doc_fields(doc).await, moved, "{why}: nothing was written");
        assert!(audit_rows(doc).await.is_empty(), "{why}");
        assert_eq!(pending_row(&p.action).await.0, "pending", "{why}");
        assert_eq!(messages(&p.thread, &token).await.len(), history, "{why}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn edit_fields_rejecting_leaves_the_document_unchanged() {
    let token = user_with(&grants(&EDITOR)).await;
    let (doc, _) = review_doc("Proveedor rechazado").await;
    let before = doc_fields(doc).await;
    let p = propose_edit(&token, &fix(doc)).await;
    let res = decide(&token, &p.action, "reject", None).await;
    res.assert_status(200);
    assert_eq!(res.body["status"], "rejected");
    assert_eq!(doc_fields(doc).await, before);
    assert!(audit_rows(doc).await.is_empty());
    assert_eq!(pending_row(&p.action).await.0, "rejected");
    assert_eq!(
        messages(&p.thread, &token).await.pop().unwrap(),
        ("assistant".to_string(), "Cancelado".to_string())
    );
    // A rejected card cannot be confirmed afterwards, and a body cannot redirect a confirm.
    assert_eq!(decide(&token, &p.action, "confirm", None).await.status, 409);
    assert_eq!(doc_fields(doc).await, before);

    let (stored, _) = review_doc("Proveedor guardado").await;
    let (other, _) = review_doc("Proveedor ajeno al pedido").await;
    let other_before = doc_fields(other).await;
    let p = propose_edit(&token, &fix(stored)).await;
    decide(
        &token,
        &p.action,
        "confirm",
        Some(json!({"id": other.to_string(), "body": {"fields": {"cae": "1"}}})),
    )
    .await
    .assert_status(200);
    assert_eq!(
        doc_fields(stored).await.0.as_deref(),
        Some("Nuevo Proveedor S.R.L.")
    );
    assert_eq!(doc_fields(other).await, other_before);
}

// ---- Arconte values in Vanti cards and reports respect the field `:read` grants (S2) -----------------

/// `base` plus the VantiOS grants and the field grants that go with the object grants, minus the
/// `:read` and `:edit` of the named document fields.
fn grants_hiding(base: &[&str], hidden: &[&str]) -> Vec<String> {
    let mut all = vec![USE.to_string()];
    all.extend(READ_GRANTS.iter().map(|g| (*g).to_string()));
    all.extend(arconte_fields::with_field_grants(&grants(base)));
    all.retain(|g| {
        !hidden.iter().any(|f| {
            g == &format!("arconte_documents.{f}:read")
                || g == &format!("arconte_documents.{f}:edit")
        })
    });
    all
}

const VISUAL_READER: [&str; 3] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "tool.vantios-visual-stats:execute",
];

pub(crate) async fn visual_query(token: &str, query: Value) -> Res {
    call(
        Method::POST,
        ACME,
        &format!("{AI}/visual-stats/query"),
        Some(token),
        Some(json!({ "query": query })),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_visual_arconte_report_needs_read_on_every_field_it_groups_filters_or_sums() {
    let full = user_with(&grants(&VISUAL_READER)).await;
    for group_by in [
        "supplier",
        "status",
        "document_type",
        "currency",
        "item",
        "month",
    ] {
        let res = visual_query(&full, json!({"source": "arconte", "groupBy": group_by})).await;
        assert_eq!(res.status, 200, "{group_by}: {}", res.body);
    }
    // (group by / filter, the field whose `:read` is missing)
    for (query, hidden) in [
        (json!({"groupBy": "supplier"}), "supplierName"),
        (json!({"groupBy": "month"}), "supplierName"),
        (json!({"groupBy": "status"}), "totalAmount"),
        (json!({"groupBy": "status"}), "currency"),
        (json!({"groupBy": "status"}), "issueDate"),
        (json!({"groupBy": "document_type"}), "documentType"),
        (json!({"groupBy": "item"}), "lines"),
        (
            json!({"groupBy": "status", "supplier": "Norte"}),
            "supplierTaxId",
        ),
        (
            json!({"groupBy": "status", "supplier": "Norte"}),
            "supplierName",
        ),
    ] {
        let token = user_with_exact(&grants_hiding(&VISUAL_READER, &[hidden])).await;
        let mut query = query;
        query["source"] = json!("arconte");
        let res = visual_query(&token, query.clone()).await;
        assert_eq!(res.status, 400, "{query} without {hidden}: {}", res.body);
        assert!(
            res.body["detail"]
                .as_str()
                .unwrap_or_default()
                .contains("No tenés permiso para leer algunos campos"),
            "{query} without {hidden}: {}",
            res.body
        );
    }
    // A field the report does not touch does not matter.
    let token = user_with_exact(&grants_hiding(&VISUAL_READER, &["cae", "buyerName"])).await;
    let res = visual_query(&token, json!({"source": "arconte", "groupBy": "supplier"})).await;
    assert_eq!(res.status, 200, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_visual_report_subtracts_credit_notes_and_leaves_no_currency_out_of_pesos() {
    let full = user_with(&grants(&VISUAL_READER)).await;
    let supplier = format!("Visual {}", Uuid::now_v7().simple());
    let (first, _) = review_doc(&supplier).await;
    let (second, _) = review_doc(&supplier).await;
    let approve = |ids: Vec<Uuid>| async move {
        sqlx::query("UPDATE arconte_documents SET status = 'approved' WHERE id = ANY($1)")
            .bind(ids)
            .execute(&sql().await)
            .await
            .unwrap();
    };
    approve(vec![first, second]).await;
    let query = json!({"source": "arconte", "groupBy": "supplier", "supplier": supplier,
                       "from": "2026-01-01"});
    let invoices = visual_query(&full, query.clone()).await;
    assert_eq!(invoices.status, 200, "{}", invoices.body);
    assert_eq!(invoices.body["currency"], "ARS");
    assert_eq!(invoices.body["breakdown"][0]["total"], "825000.00");
    assert_eq!(invoices.body["breakdown"][0]["count"], 2);

    let (note, _) = review_doc(&supplier).await;
    let (unknown, _) = review_doc(&supplier).await;
    let (other, _) = review_doc(&supplier).await;
    sqlx::query(
        "UPDATE arconte_documents SET \
           document_type = CASE WHEN id = $1 THEN 'NotaCredito' ELSE document_type END, \
           currency = CASE WHEN id = $1 THEN currency END, total_amount = 500 \
         WHERE id = ANY($2)",
    )
    .bind(note)
    .bind(vec![note, unknown, other])
    .execute(&sql().await)
    .await
    .unwrap();
    approve(vec![note, unknown, other]).await;
    let mixed = visual_query(&full, query).await;
    assert_eq!(mixed.status, 200, "{}", mixed.body);
    assert_eq!(mixed.body["currency"], "ARS");
    assert_eq!(mixed.body["breakdown"][0]["total"], "824500.00");
    assert_eq!(mixed.body["breakdown"][0]["count"], 3);
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = ANY($1)")
        .bind(vec![first, second, note, unknown, other])
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_card_of_a_credit_note_shows_its_total_negative() {
    let token = user_with(&grants(&APPROVER)).await;
    let (doc, _) = review_doc("Nota Sur S.A.").await;
    sqlx::query("UPDATE arconte_documents SET document_type = 'NotaCredito' WHERE id = $1")
        .bind(doc)
        .execute(&sql().await)
        .await
        .unwrap();
    let p = propose(&token, doc).await;
    assert_eq!(p.events[2].data["summary"], "Nota Sur S.A. · $ -412.500,00");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_shares_of_a_report_with_credit_notes_never_pass_100() {
    let full = user_with(&grants(&VISUAL_READER)).await;
    let supplier = format!("Partes {}", Uuid::now_v7().simple());
    let (invoice, _) = review_doc(&supplier).await;
    let (other, _) = review_doc(&supplier).await;
    let set = |id: Uuid, kind: &'static str, total: i32| async move {
        sqlx::query(
            "UPDATE arconte_documents SET status = 'approved', document_type = $2, \
               total_amount = $3 WHERE id = $1",
        )
        .bind(id)
        .bind(kind)
        .bind(total)
        .execute(&sql().await)
        .await
        .unwrap();
    };
    let query = json!({"source": "arconte", "groupBy": "document_type", "supplier": supplier,
                       "from": "2026-01-01"});
    let shares = |res: &Res| -> Vec<String> {
        res.body["breakdown"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["sharePercent"].as_str().unwrap().to_string())
            .collect()
    };

    // Without negative rows the shares are of the total, as before.
    set(invoice, "Factura", 3000).await;
    set(other, "NotaDebito", 1000).await;
    let plain = visual_query(&full, query.clone()).await;
    assert_eq!(plain.status, 200, "{}", plain.body);
    assert_eq!(shares(&plain), ["75.0", "25.0"], "{}", plain.body);

    // 3000 - 1000 = 2000: the invoices are 3000 of the 4000 moved, not 150 % of 2000.
    set(other, "NotaCredito", 1000).await;
    let mixed = visual_query(&full, query).await;
    assert_eq!(mixed.status, 200, "{}", mixed.body);
    assert_eq!(shares(&mixed), ["75.0", "0.0"], "{}", mixed.body);
    let main = mixed.body["kpis"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["label"] == "Principal")
        .unwrap_or_else(|| panic!("{}", mixed.body));
    assert_eq!(main["value"], "75,0 %", "the card says what the table says");
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = ANY($1)")
        .bind(vec![invoice, other])
        .execute(&sql().await)
        .await
        .unwrap();
}

/// Takes `:read` and `:edit` of one document field away from a user who already holds it.
async fn revoke_field(token: &str, field: &str) {
    let revoked = sqlx::query(
        "DELETE FROM permission_set_grants g USING user_permission_sets u \
         WHERE u.permission_set_id = g.permission_set_id AND u.user_id = $1 \
           AND g.resource_type = 'field' AND g.resource_key = $2",
    )
    .bind(sub(token))
    .bind(format!("arconte_documents.{field}"))
    .execute(&sql().await)
    .await
    .unwrap()
    .rows_affected();
    assert_eq!(revoked, 1, "{field}: one field grant row to revoke");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_saved_arconte_report_is_not_opened_after_the_person_loses_read_on_its_fields() {
    let token = user_with_exact(&grants_hiding(&VISUAL_READER, &[])).await;
    let saved = |token: String| async move {
        call(
            Method::GET,
            ACME,
            &format!("{AI}/saved?kind=visual_report&app=arconte"),
            Some(&token),
            None,
        )
        .await
    };
    let report = visual_query(&token, json!({"source": "arconte", "groupBy": "supplier"})).await;
    assert_eq!(report.status, 200, "{}", report.body);
    let created = call(
        Method::POST,
        ACME,
        &format!("{AI}/saved"),
        Some(&token),
        Some(json!({
            "kind": "visual_report",
            "appSlug": "arconte",
            "title": "Compras por proveedor",
            "visualReport": report.body,
        })),
    )
    .await;
    assert_eq!(created.status, 201, "{}", created.body);
    let id = created.body["id"].as_str().unwrap().to_string();

    // While the person reads every field the report needs, the snapshot opens as saved.
    let before = saved(token.clone()).await;
    assert_eq!(before.status, 200, "{}", before.body);
    let item = before.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == id.as_str())
        .unwrap()
        .clone();
    assert_eq!(item["title"], "Compras por proveedor");
    assert!(
        item["visualReport"]["breakdown"].is_array() && item["visualReport"]["kpis"].is_array(),
        "{item}"
    );

    // A field the report does not touch changes nothing; one it needs closes the snapshot.
    revoke_field(&token, "cae").await;
    let still = saved(token.clone()).await;
    assert!(
        still.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == id.as_str() && i["visualReport"].is_object()),
        "{}",
        still.body
    );
    revoke_field(&token, "supplierName").await;
    let after = saved(token.clone()).await;
    assert_eq!(after.status, 200, "{}", after.body);
    let item = after.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == id.as_str())
        .unwrap()
        .clone();
    assert!(item.get("visualReport").is_none(), "{item}");
    assert_eq!(item["title"], "Compras por proveedor");
    assert!(
        !after.body.to_string().contains("breakdown"),
        "no stored value is returned: {}",
        after.body
    );
    // Refreshing it is refused exactly like building the report.
    let refresh = call(
        Method::POST,
        ACME,
        &format!("{AI}/saved/{id}/refresh"),
        Some(&token),
        Some(json!({})),
    )
    .await;
    assert_eq!(refresh.status, 400, "{}", refresh.body);
    assert!(
        refresh.body["detail"]
            .as_str()
            .unwrap_or_default()
            .contains("No tenés permiso para leer algunos campos"),
        "{}",
        refresh.body
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_approve_and_export_cards_show_only_what_the_person_may_read() {
    let (doc, code) = review_doc("Proveedor reservado S.A.").await;

    // Approve: the card keeps the document code and drops the supplier and the total it may not read.
    let approver =
        user_with_exact(&grants_hiding(&APPROVER, &["supplierName", "totalAmount"])).await;
    let p = propose(&approver, doc).await;
    assert!(!p.action.is_empty(), "{:?}", p.events);
    let ask = &p.events[2].data;
    assert_eq!(ask["title"], format!("Aprobar {code}"));
    assert_eq!(ask["summary"], "", "{ask}");
    assert_eq!(pending_row(&p.action).await.4, "");
    // Only the supplier is hidden: the total still shows.
    let approver = user_with_exact(&grants_hiding(&APPROVER, &["supplierName"])).await;
    let p = propose(&approver, doc).await;
    assert_eq!(p.events[2].data["summary"], "$ 412.500,00");

    // Export: the file carries every field, so without `:read` on all of them the proposal (which
    // shows the amounts) is refused and nothing is stored.
    sqlx::query(
        "UPDATE arconte_documents SET status = 'approved', approved_at = now() WHERE id = $1",
    )
    .bind(doc)
    .execute(&sql().await)
    .await
    .unwrap();
    let exporter_grants = [
        "app.arconte:visible",
        "arconte_documents:read",
        "tool.arconte_export:execute",
        "tool.vantios-arconte-export:execute",
    ];
    let args = json!({"ids": [doc]});
    let propose_export = |token: String| {
        let args = args.clone();
        async move {
            crate::reset_settings().await;
            stub::ensure();
            let base_url = env("TENANCY_BASE_URL");
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let text = format!("[[S:tool|arconte.export_docs|{args}]] exportá");
            let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
            read_events(&mut res, |_| false).await
        }
    };
    let blind = user_with_exact(&grants_hiding(&exporter_grants, &["totalAmount"])).await;
    let events = propose_export(blind.clone()).await;
    assert_eq!(events[1].data["status"], "error", "{events:?}");
    assert_eq!(
        events[1].data["summary"],
        "No tenés permiso para leer todos los campos de los documentos y la exportación los incluye."
    );
    assert!(events.iter().all(|e| e.event != "ACTION_CONFIRM_REQUIRED"));
    assert_eq!(pending_count(sub(&blind)).await, 0);
    // Control: with every field readable the card shows the amount.
    let sighted = user_with(&grants(&exporter_grants)).await;
    let events = propose_export(sighted).await;
    let ask = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .expect("a card");
    assert!(ask.data["summary"].as_str().unwrap().contains("412.500,00"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_export_card_subtracts_credit_notes_and_never_adds_a_missing_currency_to_pesos() {
    let (invoice, _) = review_doc("Proveedor A S.A.").await;
    let (note, _) = review_doc("Proveedor A S.A.").await;
    let (unknown, _) = review_doc("Proveedor B S.A.").await;
    let ids = [invoice, note, unknown];
    sqlx::query(
        "UPDATE arconte_documents SET status = 'approved', approved_at = now(), \
           document_type = CASE WHEN id = $2 THEN 'NotaCredito' ELSE document_type END, \
           currency = CASE WHEN id = $3 THEN NULL ELSE currency END, \
           total_amount = CASE WHEN id = $2 THEN 500 WHEN id = $3 THEN 100 ELSE total_amount END \
         WHERE id = ANY($1)",
    )
    .bind(&ids[..])
    .bind(note)
    .bind(unknown)
    .execute(&sql().await)
    .await
    .unwrap();
    let exporter = user_with(&grants(&[
        "app.arconte:visible",
        "arconte_documents:read",
        "tool.arconte_export:execute",
        "tool.vantios-arconte-export:execute",
    ]))
    .await;
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &exporter, None).await;
    let args = json!({"ids": ids});
    let text = format!("[[S:tool|arconte.export_docs|{args}]] exportá");
    let mut res = post_run(&base_url, ACME, &exporter, &thread, &text, None).await;
    let events = read_events(&mut res, |_| false).await;
    let ask = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .unwrap_or_else(|| panic!("{events:?}"));
    let summary = ask.data["summary"].as_str().unwrap();
    assert!(summary.contains("$ 412.000,00"), "{summary}");
    assert!(summary.contains("100,00 (Sin moneda)"), "{summary}");
    assert!(!summary.contains("$ 100,00"), "{summary}");
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = ANY($1)")
        .bind(&ids[..])
        .execute(&sql().await)
        .await
        .unwrap();
}
