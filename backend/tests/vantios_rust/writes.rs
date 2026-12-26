//! Write actions of groups A and C (T15, S11, S13): each is offered to the model only when the
//! person holds the capability of the screen's REST route AND the action's own grant
//! `tool.vantios-<app>-<action>:execute` (Permission sets); a proposal stores a pending action and
//! changes nothing; the owner's confirmation runs the screen's own logic once, as the owner, with
//! an audit row tagged `initiatedFrom: vantios`; and the same two conditions are asked again at
//! confirmation time.

use super::*;

const AI: &str = "/api/v1/ai";
const VISIBLE_READ: [&str; 2] = ["app.arconte:visible", "arconte_documents:read"];

fn strings(g: &[&str]) -> Vec<String> {
    g.iter().map(|s| (*s).to_string()).collect()
}

/// What each action changes, read straight from the database.
/// The part of a probed state that only the action itself can change. A document's status is
/// moved on by the background `arconte.read` job after a reprocess (here it ends in `error`,
/// with no n8n behind it), so after the action only its job count must stay put.
fn settled(state: &str) -> &str {
    state.find(" jobs=").map_or(state, |at| &state[at + 1..])
}

enum Probe {
    Doc(Uuid),
    Conversation(Uuid),
    Record(Uuid),
}

impl Probe {
    async fn state(&self) -> String {
        let pool = sql().await;
        match self {
            Probe::Doc(id) => {
                let (status, jobs): (String, i64) = sqlx::query_as(
                    "SELECT status, (SELECT count(*) FROM jobs WHERE queue = 'arconte.read' \
                       AND payload::text LIKE '%' || $1::text || '%') \
                     FROM arconte_documents WHERE id = $1",
                )
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
                format!("{status} jobs={jobs}")
            }
            Probe::Conversation(id) => {
                let (closed, hitl, assigned, group): (bool, bool, Option<Uuid>, Option<String>) =
                    sqlx::query_as(
                        "SELECT is_closed, is_human_in_the_loop, assigned_user_id, \
                           assignment_group_key FROM console_conversations WHERE id = $1",
                    )
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                format!("closed={closed} hitl={hitl} assigned={assigned:?} group={group:?}")
            }
            Probe::Record(id) => {
                let deleted: bool = sqlx::query_scalar(
                    "SELECT deleted_at IS NOT NULL FROM custom_object_records WHERE id = $1",
                )
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
                format!("deleted={deleted}")
            }
        }
    }

    fn id(&self) -> Uuid {
        match self {
            Probe::Doc(id) | Probe::Conversation(id) | Probe::Record(id) => *id,
        }
    }
}

/// One action ready to be proposed: the person, the model's arguments, what the card must say and
/// what the action must change.
struct Scenario {
    tool: &'static str,
    token: String,
    /// The grants of `token` besides `tool.vantios:execute` (the action grant included).
    grants: Vec<String>,
    /// The same person without the capability of the screen (what the REST route needs), still
    /// holding the action's own grant.
    without: Vec<String>,
    /// The same person with the screen capability but without the action's own grant.
    no_grant: Vec<String>,
    args: Value,
    title: String,
    summary: String,
    probe: Probe,
    /// The `setup_audit_trail` action the confirmation writes.
    audit_action: &'static str,
    result: String,
    /// Where the audit row hangs (`target_key`).
    audit_target: String,
}

pub(crate) async fn seed_conversation(
    name: &str,
    closed: bool,
    hitl: bool,
    assigned: Option<Uuid>,
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            is_human_in_the_loop, needs_human_intervention, is_closed, closed_at, last_message_date, \
            assigned_user_id, assigned_at) \
         SELECT $1, t.id, 'Web', $2, $3, $4, false, $5, CASE WHEN $5 THEN now() END, now(), $6, \
                CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END \
         FROM tenants t WHERE t.slug = 'acme'",
    )
    .bind(id)
    .bind(format!("vt-{}", id.simple()))
    .bind(name)
    .bind(hitl)
    .bind(closed)
    .bind(assigned)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

async fn seed_document(status: &str, supplier: &str) -> (Uuid, String) {
    let (id, code) = super::actions::review_doc(supplier).await;
    sqlx::query("UPDATE arconte_documents SET status = $2 WHERE id = $1")
        .bind(id)
        .bind(status)
        .execute(&sql().await)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, description, \
           quantity, unit_price, vat_rate, amount) \
         SELECT $1, tenant_id, id, 1, 'Tornillo', 10, 100.5, 21, 1005 \
         FROM arconte_documents WHERE id = $2",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .execute(&sql().await)
    .await
    .unwrap();
    (id, code)
}

/// A custom object of acme with one record; returns `(api name, permission resource, label, id)`.
async fn seed_record(name: &str, deleted: bool) -> (String, String, Uuid) {
    let admin_token = admin().await;
    let body = json!({ "apiName": base("Vos"), "label": "Vos", "pluralLabel": "Voss" });
    let path = "/api/v1/admin/custom-objects/objects";
    let made = call(Method::POST, ACME, path, Some(&admin_token), Some(body)).await;
    made.assert_status(201);
    let api_name = made.body["apiName"].as_str().unwrap().to_string();
    let resource = made.body["permissionResource"]
        .as_str()
        .unwrap()
        .to_string();
    let record = call(
        Method::POST,
        ACME,
        &format!("/api/v1/objects/{api_name}/records"),
        Some(&admin_token),
        Some(json!({"data": {"Name": name}})),
    )
    .await;
    record.assert_status(201);
    let id: Uuid = record.body["id"].as_str().unwrap().parse().unwrap();
    if deleted {
        sqlx::query("UPDATE custom_object_records SET deleted_at = now() WHERE id = $1")
            .bind(id)
            .execute(&sql().await)
            .await
            .unwrap();
    }
    (api_name, resource, id)
}

async fn scenario(tool: &'static str) -> Scenario {
    let name = base("Juan Pérez ");
    let doc_money = "$ 412.500,00".to_string();
    match tool {
        "arconte.approve_doc" | "arconte.reprocess_doc" | "arconte.export_docs" => {
            let supplier = "Norte Logística S.A.";
            let status = if tool == "arconte.export_docs" {
                "approved"
            } else {
                "review"
            };
            let (id, code) = seed_document(status, supplier).await;
            let (action_grant, args, title, summary, audit_action, result) = match tool {
                "arconte.approve_doc" => (
                    "tool.arconte_approve:execute",
                    json!({"id": id}),
                    format!("Aprobar {code}"),
                    format!("{supplier} · {doc_money}"),
                    "approve_document",
                    format!("Documento {code} aprobado."),
                ),
                "arconte.reprocess_doc" => (
                    "tool.arconte_reprocess:execute",
                    json!({"id": id}),
                    format!("Reprocesar {code}"),
                    format!("{supplier} · {doc_money}"),
                    "reprocess_document",
                    format!("Documento {code} enviado a procesar de nuevo."),
                ),
                _ => (
                    "tool.arconte_export:execute",
                    json!({"ids": [id], "format": "csv"}),
                    "Exportar 1 factura".to_string(),
                    format!("{doc_money} · CSV"),
                    "export_documents",
                    "Se exportaron 1 factura en formato CSV. Descargá el archivo desde Arconte, eligiendo esas facturas."
                        .to_string(),
                ),
            };
            let mut grants = strings(&VISIBLE_READ);
            grants.push(action_grant.to_string());
            if tool == "arconte.reprocess_doc" {
                // Releer also asks the object `:edit` (and every field's, added by `user_with`).
                grants.push("arconte_documents:edit".to_string());
            }
            let no_grant = grants.clone();
            grants.push(grant_of(tool));
            let mut without = strings(&VISIBLE_READ);
            without.push(grant_of(tool));
            Scenario {
                tool,
                token: user_with(&grants).await,
                grants,
                without,
                no_grant,
                args,
                title,
                summary,
                probe: Probe::Doc(id),
                audit_action,
                result,
                audit_target: id.to_string(),
            }
        }
        "console.assign_thread"
        | "console.close_thread"
        | "console.reopen_thread"
        | "console.take_control"
        | "console.return_control" => {
            let target = user_with(&[]).await;
            let target_id = sub(&target);
            let (grant, closed, hitl, assigned) = match tool {
                "console.assign_thread" => {
                    ("tool.chat-console-transfer:execute", false, false, None)
                }
                "console.close_thread" => ("tool.chat-console-close:execute", false, false, None),
                "console.reopen_thread" => ("tool.chat-console-close:execute", true, false, None),
                "console.take_control" => {
                    ("tool.chat-console-take-control:execute", false, false, None)
                }
                _ => (
                    "tool.chat-console-return-control:execute",
                    false,
                    true,
                    Some(target_id),
                ),
            };
            let id = seed_conversation(&name, closed, hitl, assigned).await;
            let (args, title, summary, audit_action, result) = match tool {
                "console.assign_thread" => (
                    json!({"conversation_id": id, "user_id": target_id}),
                    format!("Asignar la conversación con {name}"),
                    "A Ana Vos".to_string(),
                    "assign",
                    "Conversación asignada.",
                ),
                "console.close_thread" => (
                    json!({"conversation_id": id}),
                    format!("Cerrar la conversación con {name}"),
                    "Sin mensajes".to_string(),
                    "close",
                    "Conversación cerrada.",
                ),
                "console.reopen_thread" => (
                    json!({"conversation_id": id}),
                    format!("Reabrir la conversación con {name}"),
                    "Sin mensajes".to_string(),
                    "reopen",
                    "Conversación reabierta.",
                ),
                "console.take_control" => (
                    json!({"conversation_id": id}),
                    format!("Tomar el control de la conversación con {name}"),
                    "El bot deja de responder y la conversación queda asignada a vos.".to_string(),
                    "take_control",
                    "Tomaste el control de la conversación.",
                ),
                _ => (
                    json!({"conversation_id": id, "unassign": true}),
                    format!("Devolver al bot la conversación con {name}"),
                    "El bot vuelve a responder y la conversación queda sin persona asignada."
                        .to_string(),
                    "return_control",
                    "La conversación volvió al bot.",
                ),
            };
            let no_grant = strings(&[grant]);
            let grants = strings(&[grant, &grant_of(tool)]);
            Scenario {
                tool,
                token: user_with(&grants).await,
                grants,
                without: vec![grant_of(tool)],
                no_grant,
                args,
                title,
                summary,
                probe: Probe::Conversation(id),
                audit_action,
                result: result.to_string(),
                audit_target: id.to_string(),
            }
        }
        _ => {
            let deleting = tool == "records.delete";
            let (api_name, resource, id) = seed_record("Cliente Pin", !deleting).await;
            let no_grant = vec![
                format!("{resource}:read"),
                format!("{resource}:delete"),
                format!("{resource}:modify_all"),
            ];
            let mut grants = no_grant.clone();
            grants.push(grant_of(tool));
            Scenario {
                tool,
                token: user_with(&grants).await,
                without: vec![
                    format!("{resource}:read"),
                    format!("{resource}:modify_all"),
                    grant_of(tool),
                ],
                no_grant,
                grants,
                args: json!({"object": api_name, "id": id}),
                title: format!(
                    "{} el registro «Cliente Pin»",
                    if deleting { "Borrar" } else { "Restaurar" }
                ),
                summary: if deleting {
                    "Vos · Se puede restaurar.".to_string()
                } else {
                    "Vos".to_string()
                },
                probe: Probe::Record(id),
                audit_action: if deleting {
                    "delete_record"
                } else {
                    "restore_record"
                },
                result: format!(
                    "Registro «Cliente Pin» {}.",
                    if deleting { "borrado" } else { "restaurado" }
                ),
                audit_target: id.to_string(),
            }
        }
    }
}

struct Proposal {
    thread: String,
    action: String,
    events: Vec<Ev>,
}

/// A turn in which the model asks for `s.tool`.
async fn propose(s: &Scenario, token: &str) -> Proposal {
    // Settings left by earlier suites on the same database (e.g. a committed budget of 0 with
    // "pause") must not turn the proposal turn into a 429; actions are granted by permission sets now.
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let text = format!("[[S:tool|{}|{}]] hacelo", s.tool, s.args);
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

pub(crate) async fn offered(token: &str) -> Vec<String> {
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let before = stub::count();
    let mut res = post_run(&base_url, ACME, token, &thread, "[[S:plain]] hola", None).await;
    read_events(&mut res, |_| false).await;
    stub::since(before)[0].tools()
}

pub(crate) async fn confirm(token: &str, action: &str) -> Res {
    call(
        Method::POST,
        ACME,
        &format!("{AI}/actions/{action}/confirm"),
        Some(token),
        None,
    )
    .await
}

pub(crate) async fn pending_status(id: &str) -> String {
    sqlx::query_scalar("SELECT status FROM ai_pending_actions WHERE id = $1")
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// The `setup_audit_trail` rows of the target: `(action, after)`.
async fn audit_of(target: &str) -> Vec<(String, Value)> {
    sqlx::query_as(
        "SELECT action, COALESCE(after, 'null'::jsonb) FROM setup_audit_trail \
         WHERE target_key = $1 ORDER BY created_at, id",
    )
    .bind(target)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

const TOOLS: [&str; 10] = ALL_ACTIONS;

/// What the person reads while the tool prepares the card.
fn label_of(tool: &str) -> &'static str {
    match tool {
        "arconte.approve_doc" => "Preparando la aprobación...",
        "arconte.reprocess_doc" => "Preparando el reprocesamiento del documento...",
        "arconte.export_docs" => "Preparando la exportación de facturas...",
        "console.assign_thread" => "Preparando la asignación de la conversación...",
        "console.close_thread" => "Preparando el cierre de la conversación...",
        "console.reopen_thread" => "Preparando la reapertura de la conversación...",
        "console.take_control" => "Preparando la toma de control de la conversación...",
        "console.return_control" => "Preparando la devolución de la conversación al bot...",
        "records.delete" => "Preparando el borrado del registro...",
        _ => "Preparando la restauración del registro...",
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_write_tool_is_offered_only_with_the_action_grant_and_the_screen_capability() {
    for tool in TOOLS {
        let s = scenario(tool).await;

        // Both held: offered.
        let on = offered(&s.token).await;
        assert!(
            on.contains(&tool.to_string()),
            "{tool} must be offered: {on:?}"
        );

        // The screen capability held but not the action's own grant: not offered.
        let plain = user_with(&s.no_grant).await;
        let off = offered(&plain).await;
        assert!(
            !off.contains(&tool.to_string()),
            "{tool} needs its own grant: {off:?}"
        );

        // The grant held but not the capability of the route: not offered.
        let granted_only = user_with(&s.without).await;
        let none = offered(&granted_only).await;
        assert!(
            !none.contains(&tool.to_string()),
            "{tool} needs its capability: {none:?}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn no_write_action_is_offered_to_a_setup_manager_without_its_grant() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let mut manager = s.no_grant.clone();
        manager.push("setup:manage".to_string());
        let tools = offered(&user_with(&manager).await).await;
        assert!(!tools.contains(&tool.to_string()), "{tool}: {tools:?}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_proposal_stores_a_pending_action_and_changes_nothing() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let before = s.probe.state().await;
        let p = propose(&s, &s.token).await;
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
            "{tool}: {names:?}"
        );
        assert_eq!(
            p.events[1].data["status"], "ok",
            "{tool}: {}",
            p.events[1].data
        );
        // The label the person sees while the tool runs is Spanish and specific.
        assert_eq!(p.events[0].data["label"], label_of(tool), "{tool}");
        let ask = &p.events[2].data;
        assert_eq!(ask["tool"], tool);
        assert_eq!(ask["title"], s.title, "{tool}");
        assert_eq!(ask["summary"], s.summary, "{tool}");
        let row: (String, String, Value, String, String) = sqlx::query_as(
            "SELECT status, tool_name, payload, title, summary FROM ai_pending_actions WHERE id = $1",
        )
        .bind(Uuid::parse_str(&p.action).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap();
        assert_eq!((row.0.as_str(), row.1.as_str()), ("pending", tool));
        assert_eq!((row.3, row.4), (s.title.clone(), s.summary.clone()));
        // Only ids and validated arguments are stored, never the title's names.
        assert!(!row.2.to_string().contains("Pérez"), "{tool}: {}", row.2);
        assert_eq!(
            s.probe.state().await,
            before,
            "{tool}: a proposal changes nothing"
        );
        assert!(
            audit_of(&s.audit_target)
                .await
                .iter()
                .all(|(_, after)| after["initiatedFrom"] != "vantios"),
            "{tool}"
        );
        // The model is told it was NOT done, and hears the generic label, not the record's data.
        let calls = stub::since(stub::count() - 1);
        let told = &calls[0].tool_results()[0];
        assert!(told.contains("NO se ejecutó"), "{tool}: {told}");
        if tool != "arconte.approve_doc" {
            assert!(
                !told.contains("Pérez") && !told.contains("Norte"),
                "{tool}: {told}"
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_owner_confirms_once_and_the_action_is_audited_as_coming_from_vantios() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let before = s.probe.state().await;
        let p = propose(&s, &s.token).await;
        assert!(
            !p.action.is_empty(),
            "{tool}: {:?}",
            p.events.iter().map(|e| &e.event).collect::<Vec<_>>()
        );

        let done = confirm(&s.token, &p.action).await;
        done.assert_status(200);
        assert_eq!(done.body["status"], "confirmed", "{tool}");
        assert_eq!(done.body["resultSummary"], s.result, "{tool}");
        let after = s.probe.state().await;
        assert_ne!(after, before, "{tool}: the action ran");
        assert_eq!(pending_status(&p.action).await, "confirmed");

        let audit = audit_of(&s.audit_target).await;
        let mine: Vec<&(String, Value)> = audit
            .iter()
            .filter(|(_, a)| a["initiatedFrom"] == "vantios")
            .collect();
        assert_eq!(mine.len(), 1, "{tool}: {audit:?}");
        assert_eq!(mine[0].0, s.audit_action, "{tool}");
        assert_eq!(mine[0].1["pendingActionId"], p.action, "{tool}");

        // Exactly once: a second confirm (and a reject) are conflicts and change nothing.
        for verb in ["confirm", "reject"] {
            let again = call(
                Method::POST,
                ACME,
                &format!("{AI}/actions/{}/{verb}", p.action),
                Some(&s.token),
                None,
            )
            .await;
            assert_eq!(again.status, 409, "{tool} {verb}: {}", again.body);
            assert_eq!(again.body["code"], "AI_ACTION_NOT_PENDING");
        }
        assert_eq!(settled(&s.probe.state().await), settled(&after), "{tool}");
        assert_eq!(audit_of(&s.audit_target).await.len(), audit.len(), "{tool}");
        let history = call(
            Method::GET,
            ACME,
            &format!("{AI}/threads/{}", p.thread),
            Some(&s.token),
            None,
        )
        .await;
        let last = history.body["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_str()
            .unwrap()
            .to_string();
        if tool != "arconte.approve_doc" {
            assert!(last.starts_with(&s.title), "{tool}: {last}");
            assert!(last.contains("confirmado por Ana Vos · "), "{tool}: {last}");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_action_grant_revoked_after_the_proposal_is_refused_and_nothing_runs() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let p = propose(&s, &s.token).await;
        let before = s.probe.state().await;
        let audits = audit_of(&s.audit_target).await.len();
        // The admin removes the action grant from the person's sets (the screen grants stay).
        set_grants(&s.token, &s.no_grant).await;
        let res = confirm(&s.token, &p.action).await;
        assert_eq!(res.status, 403, "{tool}: {}", res.body);
        assert_eq!(res.body["code"], "AI_ACTION_NOT_GRANTED", "{tool}");
        assert_eq!(
            res.body["detail"],
            "No tenés permiso para esta acción. Un administrador puede asignarla en Conjuntos de permisos."
        );
        assert_eq!(s.probe.state().await, before, "{tool}");
        assert_eq!(audit_of(&s.audit_target).await.len(), audits, "{tool}");
        assert_eq!(pending_status(&p.action).await, "pending", "{tool}");
        // Granted again, the same card can still be confirmed.
        set_grants(&s.token, &s.grants).await;
        confirm(&s.token, &p.action).await.assert_status(200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_capability_revoked_after_the_proposal_blocks_the_confirmation() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let p = propose(&s, &s.token).await;
        let before = s.probe.state().await;
        let audits = audit_of(&s.audit_target).await.len();
        // The person keeps VantiOS and the read grants but loses the capability of the route.
        set_grants(&s.token, &s.without).await;
        let res = confirm(&s.token, &p.action).await;
        assert_eq!(res.status, 403, "{tool}: {}", res.body);
        assert_eq!(res.body["code"], "FORBIDDEN", "{tool}");
        assert_eq!(s.probe.state().await, before, "{tool}");
        assert_eq!(audit_of(&s.audit_target).await.len(), audits, "{tool}");
        assert_eq!(pending_status(&p.action).await, "pending", "{tool}");
        // Granted again, the card works.
        set_grants(&s.token, &s.grants).await;
        confirm(&s.token, &p.action).await.assert_status(200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_record_that_changed_after_the_proposal_blocks_the_confirmation() {
    let pool = sql().await;

    // A conversation somebody else already closed.
    let s = scenario("console.close_thread").await;
    let p = propose(&s, &s.token).await;
    sqlx::query(
        "UPDATE console_conversations SET is_closed = true, closed_at = now() WHERE id = $1",
    )
    .bind(s.probe.id())
    .execute(&pool)
    .await
    .unwrap();
    let res = confirm(&s.token, &p.action).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(res.body["code"], "CONVERSATION_ALREADY_CLOSED");
    assert_eq!(pending_status(&p.action).await, "pending");
    assert!(audit_of(&s.audit_target).await.is_empty());

    // A record somebody else already deleted.
    let s = scenario("records.delete").await;
    let p = propose(&s, &s.token).await;
    sqlx::query("UPDATE custom_object_records SET deleted_at = now() WHERE id = $1")
        .bind(s.probe.id())
        .execute(&pool)
        .await
        .unwrap();
    let res = confirm(&s.token, &p.action).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(res.body["code"], "RECORD_ALREADY_DELETED");
    assert!(audit_of(&s.audit_target).await.is_empty());

    // An export whose document left the approved state.
    let s = scenario("arconte.export_docs").await;
    let p = propose(&s, &s.token).await;
    sqlx::query("UPDATE arconte_documents SET status = 'review' WHERE id = $1")
        .bind(s.probe.id())
        .execute(&pool)
        .await
        .unwrap();
    let res = confirm(&s.token, &p.action).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(s.probe.state().await, "review jobs=0");
    assert!(audit_of(&s.audit_target).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_proposal_that_cannot_work_is_refused_without_storing_anything() {
    let pending = |user: Uuid| async move {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM ai_pending_actions WHERE user_id = $1")
            .bind(user)
            .fetch_one(&sql().await)
            .await
            .unwrap()
    };
    // Closing an already closed conversation, reopening an open one, a bot-held conversation
    // returned again, and an unknown id.
    let closed = scenario("console.reopen_thread").await;
    let mut s = scenario("console.close_thread").await;
    s.args = closed.args.clone();
    let p = propose(&s, &s.token).await;
    assert!(p.action.is_empty(), "closing a closed conversation");
    assert_eq!(p.events[1].data["status"], "error");
    assert_eq!(pending(sub(&s.token)).await, 0);

    let mut s = scenario("console.return_control").await;
    s.args = json!({"conversation_id": Uuid::now_v7()});
    let p = propose(&s, &s.token).await;
    assert!(p.action.is_empty(), "unknown conversation");
    assert_eq!(p.events[1].data["status"], "error");
    assert_eq!(pending(sub(&s.token)).await, 0);

    // A malformed id never reaches the database.
    let mut s = scenario("arconte.reprocess_doc").await;
    s.args = json!({"id": "no-es-uuid"});
    let p = propose(&s, &s.token).await;
    assert!(p.action.is_empty());
    assert_eq!(p.events[1].data["status"], "error");
    assert_eq!(pending(sub(&s.token)).await, 0);

    // Control: the same tool with a valid request does store a card.
    let ok = scenario("console.close_thread").await;
    let p = propose(&ok, &ok.token).await;
    assert!(
        !p.action.is_empty(),
        "a valid proposal stores a pending action"
    );
    assert_eq!(pending(sub(&ok.token)).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn arconte_tools_need_the_app_visible_not_only_the_read_grant() {
    let arconte = |tools: &[String]| -> Vec<String> {
        tools
            .iter()
            .filter(|t| t.starts_with("arconte."))
            .cloned()
            .collect()
    };
    // Reads documents and holds every Arconte action grant, but the app is not visible.
    let all = [
        "arconte_documents:read",
        "arconte_documents:edit",
        "tool.arconte_approve:execute",
        "tool.arconte_export:execute",
        "tool.arconte_reprocess:execute",
        "tool.vantios-arconte-approve:execute",
        "tool.vantios-arconte-reprocess:execute",
        "tool.vantios-arconte-export:execute",
    ];
    let hidden_app = user_with(&strings(&all)).await;
    assert!(arconte(&offered(&hidden_app).await).is_empty());
    // Visible and hidden at once: hidden wins (the same rule as the navigation).
    let mut both = strings(&all);
    both.extend(strings(&["app.arconte:visible", "app.arconte:hidden"]));
    assert!(arconte(&offered(&user_with(&both).await).await).is_empty());
    // With the app visible the same grants offer the read and the write tools.
    let mut visible = strings(&all);
    visible.push("app.arconte:visible".to_string());
    let tools = arconte(&offered(&user_with(&visible).await).await);
    for expected in [
        "arconte.list_docs",
        "arconte.insights",
        "arconte.approve_doc",
        "arconte.reprocess_doc",
        "arconte.export_docs",
    ] {
        assert!(
            tools.contains(&expected.to_string()),
            "{expected}: {tools:?}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_export_card_cut_at_500_says_how_many_approved_documents_exist() {
    let pool = sql().await;
    let live_approved = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM arconte_documents d JOIN tenants t ON t.id = d.tenant_id \
             WHERE t.slug = 'acme' AND d.status = 'approved' AND d.deleted_at IS NULL",
        )
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    // Leftovers of an aborted run never count.
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE supplier_name LIKE 'Tope %' AND deleted_at IS NULL")
        .execute(&pool)
        .await
        .unwrap();
    let mut s = scenario("arconte.export_docs").await;
    s.args = json!({});
    // Not capped: the current wording stays (when the shared database holds a few approved ones).
    let known = live_approved().await;
    if (2..=500).contains(&known) {
        let p = propose(&s, &s.token).await;
        let ask = &p
            .events
            .iter()
            .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
            .unwrap()
            .data;
        assert_eq!(ask["title"], format!("Exportar {known} facturas aprobadas"));
    }

    // Past the cap the card says 500 of N and the total covers those 500 only.
    let ids: Vec<Uuid> = (0..501).map(|_| Uuid::now_v7()).collect();
    let numbers: Vec<String> = (0..501).map(|n| format!("Tope {n}")).collect();
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, supplier_name, \
           document_number, validation, alert_count, human_touched, created_at, document_type, \
           letter, point_of_sale, supplier_tax_id, issue_date, currency, total_amount) \
         SELECT x.id, t.id, 'approved', 'upload', x.name, x.name, '[]'::jsonb, 0, false, now(), \
           'Factura', 'A', '0004', '30-71234567-8', DATE '2026-06-18', 'ARS', 10 \
         FROM tenants t, unnest($1::uuid[], $2::text[]) AS x(id, name) WHERE t.slug = 'acme'",
    )
    .bind(&ids)
    .bind(&numbers)
    .execute(&pool)
    .await
    .unwrap();
    let total = live_approved().await;
    assert!(total > 500);
    let p = propose(&s, &s.token).await;
    let ask = &p
        .events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .unwrap()
        .data;
    assert_eq!(
        ask["title"],
        format!("Exportar 500 de {total} facturas aprobadas")
    );
    assert!(
        ask["summary"].as_str().unwrap().starts_with("$"),
        "{}",
        ask["summary"]
    );
    // The card still stores exactly the 500 it names (strict confirm semantics unchanged).
    let stored: Value =
        sqlx::query_scalar("SELECT payload FROM ai_pending_actions WHERE id = $1::uuid")
            .bind(&p.action)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored["ids"].as_array().unwrap().len(), 500);
    sqlx::query(
        "UPDATE arconte_documents SET deleted_at = now() WHERE supplier_name LIKE 'Tope %'",
    )
    .execute(&pool)
    .await
    .unwrap();
}

/// A stock typed by VantiOS is a count, like the same write from the screen (sellium-records S3).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_confirmed_stock_update_moves_the_ledger() {
    let admin_token = admin().await;
    let body = json!({ "data": { "Name": base("Prod "), "stock": 25 } });
    let path = "/api/v1/objects/Product/records";
    let made = call(Method::POST, ACME, path, Some(&admin_token), Some(body)).await;
    made.assert_status(201);
    let id: Uuid = made.body["id"].as_str().unwrap().parse().unwrap();
    let mut grants = strings(&[
        "products:read",
        "products:edit",
        "products:view_all",
        "products:modify_all",
        "products.stock:edit",
        "tool.vantios-records-update:execute",
        "tool.vantios-records-read:execute",
        "tool.sellium-stock-adjust:execute",
    ]);
    grants.push("tool.vantios:execute".into());
    let token = user_with(&grants).await;
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let args = json!({"object": "Product", "id": id, "data": {"stock": 100}});
    let text = format!("[[S:tool|records.update|{args}]] hacelo");
    let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let action = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .map(|e| e.data["pending_action_id"].as_str().unwrap().to_string())
        .expect("a pending action");
    confirm(&token, &action).await.assert_status(200);
    let ledger: Vec<(i32, String)> = sqlx::query_as(
        "SELECT delta, reason FROM stock_movements WHERE product_id = $1 ORDER BY created_at, id",
    )
    .bind(id)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert_eq!(
        ledger,
        [(25, "seed".to_string()), (75, "count".to_string())]
    );
    let now: i32 = sqlx::query_scalar(
        "SELECT (data ->> 'stock')::int FROM custom_object_records WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(now, 100);
}

/// sellium-records X1: without «Ajustar stock» VantiOS says so instead of proposing, and a
/// proposal made with it writes nothing once it is gone.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_stock_update_without_the_adjust_grant_is_neither_proposed_nor_confirmed() {
    let admin_token = admin().await;
    let body = json!({ "data": { "Name": base("Prod "), "stock": 25 } });
    let path = "/api/v1/objects/Product/records";
    let made = call(Method::POST, ACME, path, Some(&admin_token), Some(body)).await;
    made.assert_status(201);
    let id: Uuid = made.body["id"].as_str().unwrap().parse().unwrap();
    let grants = strings(&[
        "products:read",
        "products:edit",
        "products:view_all",
        "products:modify_all",
        "products.stock:edit",
        "tool.vantios-records-update:execute",
        "tool.vantios-records-read:execute",
        "tool.vantios:execute",
    ]);
    let token = user_with(&grants).await;
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let args = json!({"object": "Product", "id": id, "data": {"stock": 100}});
    let text = format!("[[S:tool|records.update|{args}]] hacelo");

    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
    let events = read_events(&mut res, |_| false).await;
    assert!(events.iter().all(|e| e.event != "ACTION_CONFIRM_REQUIRED"));
    let said: Vec<String> = events.iter().map(|e| e.data.to_string()).collect();
    assert!(said.join("\n").contains("Ajustar stock"), "{said:?}");

    // Proposed with the grant, confirmed after it was taken away.
    let adjust = strings(&["tool.sellium-stock-adjust:execute"]);
    let both: Vec<String> = grants.iter().chain(&adjust).cloned().collect();
    let token = user_with(&both).await;
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
    let events = read_events(&mut res, |_| false).await;
    let action = events
        .iter()
        .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
        .map(|e| e.data["pending_action_id"].as_str().unwrap().to_string())
        .expect("a pending action");
    sqlx::query(
        "DELETE FROM permission_set_grants g USING user_permission_sets u \
         WHERE g.permission_set_id = u.permission_set_id AND u.user_id = $1 \
           AND g.resource_key = 'sellium-stock-adjust'",
    )
    .bind(sub(&token))
    .execute(&sql().await)
    .await
    .unwrap();
    let refused = confirm(&token, &action).await;
    assert_ne!(refused.status.as_u16(), 200, "{}", refused.body);
    let now: i32 = sqlx::query_scalar(
        "SELECT (data ->> 'stock')::int FROM custom_object_records WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(now, 25);
}

/// The Laboratory is handed out only by who has it (`PLATFORM_TOOLS`): VantiOS is no way around.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_user_created_by_vantios_does_not_get_the_laboratory_from_who_lacks_it() {
    let lab = "tool.agent-lab:execute";
    let grants = strings(&[
        "setup:manage",
        "tool.vantios:execute",
        "tool.vantios-users-read:execute",
        "tool.vantios-users-create:execute",
    ]);
    let with: Vec<String> = grants.iter().cloned().chain(strings(&[lab])).collect();
    let holder = user_with(&with).await;
    let set = base("lab-").to_lowercase();
    let body = json!({ "key": set, "label": "Lab", "grants": [lab] });
    let path = "/api/v1/permission-sets";
    let made = call(Method::POST, ACME, path, Some(&holder), Some(body)).await;
    made.assert_status(201);

    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    for (token, status) in [(user_with(&grants).await, 403), (holder, 200)] {
        let email = format!("{}@example.com", base("new-").to_lowercase());
        let args = json!({ "email": email, "name": "Nueva", "permission_set_keys": [set] });
        let text = format!("[[S:tool|users.create|{args}]] hacelo");
        let thread = new_thread(&base_url, ACME, &token, None).await;
        let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
        let events = read_events(&mut res, |_| false).await;
        let action = events
            .iter()
            .find(|e| e.event == "ACTION_CONFIRM_REQUIRED")
            .map(|e| e.data["pending_action_id"].as_str().unwrap().to_string())
            .expect("a pending action");
        let res = confirm(&token, &action).await;
        assert_eq!(res.status.as_u16(), status, "{}", res.body);
        let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE email = $1")
            .bind(&email)
            .fetch_one(&sql().await)
            .await
            .unwrap();
        assert_eq!(stored, i64::from(status == 200));
    }
}
