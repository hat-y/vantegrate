//! Order actions of group B (T16, S11, S13): `orders.confirm`, `orders.cancel`, `orders.rollback`,
//! `orders.ship` and `orders.deliver`. Each is offered only to a person who holds what the REST
//! route of the order asks (the grant of its step, and `orders:modify_all` as well for the rollback) AND
//! the action's own grant (`tool.vantios-orders-<action>:execute`, from Permission sets); a
//! proposal stores a pending action and changes nothing; the owner's confirmation runs the REST
//! route's own logic once (same status, stock moves and record audit as the route) tagged
//! `initiatedFrom: vantios`; and an order that moved on since the proposal, a revoked grant or a
//! revoked capability stop the confirmation.

use super::writes::{confirm, offered, pending_status};
use super::*;

const AI: &str = "/api/v1/ai";
const TOOLS: [&str; 5] = [
    "orders.confirm",
    "orders.cancel",
    "orders.rollback",
    "orders.ship",
    "orders.deliver",
];
/// 100 in stock, 10 per order at 4.125.000 cents: $ 412.500,00 (the example of the spec).
const STOCK: i64 = 100;
const QTY: i64 = 10;
const PRICE_CENTS: i64 = 4_125_000;

fn strings(g: &[&str]) -> Vec<String> {
    g.iter().map(|s| (*s).to_string()).collect()
}

/// An order of acme with its product and customer.
struct Fx {
    id: String,
    number: String,
    product: String,
    customer: String,
    customer_name: String,
}

async fn rest(token: &str, method: Method, path: &str, body: Option<Value>) -> Res {
    call(method, ACME, path, Some(token), body).await
}

async fn create(admin_token: &str, object: &str, data: Value, items: Option<Value>) -> Res {
    let mut body = json!({ "data": data });
    if let Some(items) = items {
        body["items"] = items;
    }
    let path = format!("/api/v1/objects/{object}/records");
    let res = rest(admin_token, Method::POST, &path, Some(body)).await;
    res.assert_status(201);
    res
}

/// The grant of the step a tool moves (sellium-records S19).
fn step_of(tool: &str) -> &'static str {
    match tool {
        "orders.confirm" | "orders.rollback" => "tool.sellium-orders-confirm:execute",
        "orders.ship" | "orders.deliver" => "tool.sellium-orders-dispatch:execute",
        _ => "tool.sellium-orders-cancel:execute",
    }
}

async fn act(token: &str, order: &str, what: &str) -> Res {
    let path = format!("/api/v1/objects/Order/records/{order}/actions/{what}");
    rest(token, Method::POST, &path, Some(json!({}))).await
}

/// A draft order (made by the admin) walked through the REST actions of `path`.
async fn fixture(path: &[&str]) -> Fx {
    let admin_token = admin().await;
    let name = base("Juan Pérez ");
    let customer = create(&admin_token, "Customer", json!({ "Name": name }), None).await;
    let product = create(
        &admin_token,
        "Product",
        json!({ "Name": base("Prod "), "stock": STOCK, "priceCents": PRICE_CENTS }),
        None,
    )
    .await;
    let items = json!([{ "productId": product.body["id"], "qty": QTY }]);
    let data = json!({ "Name": base("Ord "), "customerId": customer.body["id"] });
    let order = create(&admin_token, "Order", data, Some(items)).await;
    let id = order.body["id"].as_str().unwrap().to_string();
    for what in path {
        act(&admin_token, &id, what).await.assert_status(200);
    }
    Fx {
        id,
        number: order.body["data"]["orderNumber"]
            .as_str()
            .unwrap()
            .to_string(),
        product: product.body["id"].as_str().unwrap().to_string(),
        customer: customer.body["id"].as_str().unwrap().to_string(),
        customer_name: name,
    }
}

/// Hands the order and its customer to the person (private visibility: the owner reaches them).
async fn give(fx: &Fx, token: &str) {
    sqlx::query("UPDATE custom_object_records SET owner_id = $1 WHERE id = ANY($2)")
        .bind(sub(token))
        .bind(vec![
            Uuid::parse_str(&fx.id).unwrap(),
            Uuid::parse_str(&fx.customer).unwrap(),
        ])
        .execute(&sql().await)
        .await
        .unwrap();
}

/// What an action changes, read straight from the database.
#[derive(Debug, PartialEq)]
struct State {
    status: String,
    stock: Option<i32>,
    ledger: Vec<(i32, String)>,
    audit_rows: i64,
}

async fn state(fx: &Fx) -> State {
    let pool = sql().await;
    let order = Uuid::parse_str(&fx.id).unwrap();
    let product = Uuid::parse_str(&fx.product).unwrap();
    State {
        status: sqlx::query_scalar(
            "SELECT data ->> 'status' FROM custom_object_records WHERE id = $1",
        )
        .bind(order)
        .fetch_one(&pool)
        .await
        .unwrap(),
        stock: sqlx::query_scalar("SELECT quantity FROM product_stock WHERE product_id = $1")
            .bind(product)
            .fetch_optional(&pool)
            .await
            .unwrap(),
        ledger: sqlx::query_as(
            "SELECT delta, reason FROM stock_movements WHERE product_id = $1 \
             ORDER BY created_at, id",
        )
        .bind(product)
        .fetch_all(&pool)
        .await
        .unwrap(),
        audit_rows: sqlx::query_scalar(
            "SELECT count(*) FROM custom_object_record_audit WHERE record_id = $1",
        )
        .bind(order)
        .fetch_one(&pool)
        .await
        .unwrap(),
    }
}

/// The last record audit row of the order: `(operation, old status, new status, actor)`.
async fn last_audit(fx: &Fx) -> (String, Option<String>, Option<String>, Option<Uuid>) {
    sqlx::query_as(
        "SELECT operation, old_value ->> 'status', new_value ->> 'status', actor_id \
         FROM custom_object_record_audit WHERE record_id = $1 ORDER BY created_at DESC, id DESC \
         LIMIT 1",
    )
    .bind(Uuid::parse_str(&fx.id).unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// The `setup_audit_trail` rows of the order: `(action, after)`.
async fn setup_audit(fx: &Fx) -> Vec<(String, Value)> {
    sqlx::query_as(
        "SELECT action, COALESCE(after, 'null'::jsonb) FROM setup_audit_trail \
         WHERE target_key = $1 ORDER BY created_at, id",
    )
    .bind(&fx.id)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// One action ready to be proposed.
struct Sc {
    tool: &'static str,
    /// The route of the order the action stands for.
    route: &'static str,
    path: &'static [&'static str],
    after: &'static str,
    verb: &'static str,
    done: &'static str,
    /// What somebody else could do to the order meanwhile (a different, valid transition).
    meanwhile: &'static str,
    token: String,
    /// Screen capability and action grant.
    grants: Vec<String>,
    /// The action grant without the capability of the route.
    without: Vec<String>,
    /// The capability of the route without the action grant.
    no_grant: Vec<String>,
    fx: Fx,
}

impl Sc {
    fn title(&self) -> String {
        format!("{} el pedido {}", self.verb, self.fx.number)
    }

    fn summary(&self) -> String {
        format!("{} · $ 412.500,00", self.fx.customer_name)
    }

    fn result(&self) -> String {
        format!("Pedido {} {}", self.fx.number, self.done)
    }
}

async fn scenario(tool: &'static str) -> Sc {
    let (route, path, after, verb, done, meanwhile): (&str, &[&str], &str, &str, &str, &str) =
        match tool {
            "orders.confirm" => (
                "confirm",
                &[],
                "confirmado",
                "Confirmar",
                "confirmado y su stock reservado.",
                "cancel",
            ),
            "orders.cancel" => (
                "cancel",
                &["confirm"],
                "cancelado",
                "Cancelar",
                "cancelado.",
                "ship",
            ),
            "orders.rollback" => (
                "rollback",
                &["confirm"],
                "borrador",
                "Volver a borrador",
                "vuelto a borrador.",
                "ship",
            ),
            "orders.ship" => (
                "ship",
                &["confirm"],
                "enviado",
                "Marcar como enviado",
                "marcado como enviado.",
                "cancel",
            ),
            _ => (
                "deliver",
                &["confirm", "ship"],
                "entregado",
                "Marcar como entregado",
                "marcado como entregado.",
                "deliver",
            ),
        };
    // Editing the order is in neither: the step's grant alone moves it.
    let mut grants = strings(&["orders:read", "customers:read", step_of(tool)]);
    let mut without = strings(&["orders:read", "orders:edit", "customers:read"]);
    if tool == "orders.rollback" {
        grants.push("orders:modify_all".into());
    }
    without.sort();
    let no_grant = grants.clone();
    grants.push(grant_of(tool));
    without.push(grant_of(tool));
    let token = user_with(&grants).await;
    let fx = fixture(path).await;
    give(&fx, &token).await;
    Sc {
        tool,
        route,
        path,
        after,
        verb,
        done,
        meanwhile,
        token,
        grants,
        without,
        no_grant,
        fx,
    }
}

struct Proposal {
    thread: String,
    action: String,
    events: Vec<Ev>,
}

async fn propose(token: &str, tool: &str, args: &Value) -> Proposal {
    // Settings left by earlier suites on the same database (e.g. a committed budget of 0 with
    // "pause") must not turn the proposal turn into a 429; actions are granted by permission sets now.
    crate::reset_settings().await;
    stub::ensure();
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let text = format!("[[S:tool|{tool}|{args}]] hacelo");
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

async fn propose_for(s: &Sc) -> Proposal {
    propose(&s.token, s.tool, &json!({ "id": s.fx.id })).await
}

fn label_of(tool: &str) -> &'static str {
    match tool {
        "orders.confirm" => "Preparando la confirmación del pedido...",
        "orders.cancel" => "Preparando la cancelación del pedido...",
        "orders.rollback" => "Preparando la vuelta a borrador del pedido...",
        "orders.ship" => "Preparando el envío del pedido...",
        _ => "Preparando la entrega del pedido...",
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_order_action_is_offered_only_with_the_action_grant_and_the_screen_capability() {
    for tool in TOOLS {
        let s = scenario(tool).await;

        let on = offered(&s.token).await;
        assert!(
            on.contains(&tool.to_string()),
            "{tool} must be offered: {on:?}"
        );

        // The capability of the route without the action's own grant: not offered.
        let plain = user_with(&s.no_grant).await;
        let off = offered(&plain).await;
        assert!(
            !off.contains(&tool.to_string()),
            "{tool} needs its grant: {off:?}"
        );

        // The action's grant without the capability of the route: not offered.
        let granted_only = user_with(&s.without).await;
        let none = offered(&granted_only).await;
        assert!(!none.contains(&tool.to_string()), "{tool}: {none:?}");
    }
    // Nobody gets an order action from the screen capability alone.
    let s = scenario("orders.confirm").await;
    let tools = offered(&user_with(&s.no_grant).await).await;
    assert!(!tools.iter().any(|t| t.starts_with("orders.")), "{tools:?}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_rollback_needs_edit_and_modify_all_to_be_offered_or_confirmed() {
    let tool = "orders.rollback";
    let both = scenario(tool).await;
    assert!(offered(&both.token).await.contains(&tool.to_string()));

    // `modify_all` without the confirm grant, and the grant without `modify_all`: not offered.
    let confirm_step = "tool.sellium-orders-confirm:execute";
    let dispatch_step = "tool.sellium-orders-dispatch:execute";
    let own = [grant_of("orders.rollback"), grant_of("orders.ship")];
    let with_own = |g: &[&str]| {
        let mut all = strings(g);
        all.extend(own.iter().cloned());
        all
    };
    let only_modify_all = user_with(&with_own(&["orders:read", "orders:modify_all"])).await;
    let only_step = user_with(&with_own(&["orders:read", confirm_step, dispatch_step])).await;
    for (who, token) in [("modify_all", &only_modify_all), ("grant", &only_step)] {
        let tools = offered(token).await;
        assert!(!tools.contains(&tool.to_string()), "only {who}: {tools:?}");
    }
    // `modify_all` alone also reaches no other order action; the dispatch grant still ships.
    let ships = offered(&only_step).await;
    assert!(ships.contains(&"orders.ship".to_string()), "{ships:?}");
    assert!(
        !offered(&only_modify_all)
            .await
            .contains(&"orders.ship".to_string())
    );

    // The same two conditions again at confirmation: losing either one blocks it, and the card
    // stays pending and runs once both are back.
    let p = propose_for(&both).await;
    assert!(!p.action.is_empty());
    let before = state(&both.fx).await;
    for (lost, keep) in [
        (confirm_step, "orders:modify_all"),
        ("orders:modify_all", confirm_step),
    ] {
        set_grants(&both.token, &with_own(&["orders:read", keep])).await;
        let res = confirm(&both.token, &p.action).await;
        assert_eq!(res.status, 403, "lost {lost}: {}", res.body);
        assert_eq!(res.body["code"], "FORBIDDEN", "lost {lost}");
        assert!(
            res.body["detail"].as_str().unwrap().contains(lost),
            "lost {lost}: {}",
            res.body
        );
        assert_eq!(state(&both.fx).await, before, "lost {lost}");
        assert_eq!(pending_status(&p.action).await, "pending");
    }
    set_grants(&both.token, &both.grants).await;
    confirm(&both.token, &p.action).await.assert_status(200);
    assert_eq!(state(&both.fx).await.status, "borrador");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn setup_lists_a_set_as_able_to_roll_back_only_when_it_holds_the_step_and_modify_all() {
    let admin_token = admin().await;
    let make = |grants: Vec<&'static str>| {
        let admin_token = admin_token.clone();
        async move {
            let key = base("vos-ord-");
            let body = json!({ "key": key, "label": key, "grants": grants });
            rest(
                &admin_token,
                Method::POST,
                "/api/v1/permission-sets",
                Some(body),
            )
            .await
            .assert_status(201);
            key
        }
    };
    let rollback_grant = "tool.vantios-orders-rollback:execute";
    let ship_grant = "tool.vantios-orders-ship:execute";
    let confirm_step = "tool.sellium-orders-confirm:execute";
    let dispatch_step = "tool.sellium-orders-dispatch:execute";
    let only_modify_all = make(vec!["orders:modify_all", rollback_grant, ship_grant]).await;
    let only_step = make(vec![
        confirm_step,
        dispatch_step,
        rollback_grant,
        ship_grant,
    ])
    .await;
    let both = make(vec![
        confirm_step,
        dispatch_step,
        "orders:modify_all",
        rollback_grant,
        ship_grant,
    ])
    .await;
    // The capability of the screen without the action's own grant is not listed.
    let no_grant = make(vec![confirm_step, dispatch_step, "orders:modify_all"]).await;
    // The action's own grant without any capability is not listed either.
    let grant_only = make(vec![rollback_grant, ship_grant]).await;

    let listed = rest(
        &admin_token,
        Method::GET,
        "/api/v1/admin/vantios/actions",
        None,
    )
    .await;
    listed.assert_status(200);
    let sets = |key: &str| -> Vec<String> {
        let action = listed
            .body
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["key"] == key)
            .unwrap();
        action["permissionSets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["key"].as_str().unwrap().to_string())
            .collect()
    };
    let rollback = sets("orders.rollback");
    assert!(rollback.contains(&both), "{rollback:?}");
    assert!(!rollback.contains(&only_modify_all), "{rollback:?}");
    assert!(!rollback.contains(&only_step), "{rollback:?}");
    assert!(!rollback.contains(&no_grant), "{rollback:?}");
    assert!(!rollback.contains(&grant_only), "{rollback:?}");
    let ship = sets("orders.ship");
    assert!(
        ship.contains(&both) && ship.contains(&only_step),
        "{ship:?}"
    );
    assert!(!ship.contains(&only_modify_all), "{ship:?}");
    assert!(
        !ship.contains(&no_grant) && !ship.contains(&grant_only),
        "{ship:?}"
    );
    let label = |key: &str| {
        listed
            .body
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["key"] == key)
            .unwrap()["requiredCapability"]
            .clone()
    };
    assert_eq!(
        label("orders.rollback"),
        "tool.sellium-orders-confirm:execute + orders:modify_all"
    );
    assert_eq!(label("orders.confirm"), confirm_step);
    let grant_key = |key: &str| {
        listed
            .body
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["key"] == key)
            .unwrap()["grantKey"]
            .clone()
    };
    assert_eq!(
        grant_key("orders.confirm"),
        "tool.vantios-orders-confirm:execute"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_proposal_words_the_card_from_the_real_order_stores_a_pending_action_and_changes_nothing()
{
    for tool in TOOLS {
        let s = scenario(tool).await;
        let before = state(&s.fx).await;
        let setup_before = setup_audit(&s.fx).await.len();
        let p = propose_for(&s).await;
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
        assert_eq!(p.events[0].data["label"], label_of(tool), "{tool}");
        let ask = &p.events[2].data;
        assert_eq!(ask["tool"], tool);
        assert_eq!(ask["title"], s.title(), "{tool}");
        assert_eq!(ask["summary"], s.summary(), "{tool}");
        let row: (String, String, Value, String, String) = sqlx::query_as(
            "SELECT status, tool_name, payload, title, summary FROM ai_pending_actions WHERE id = $1",
        )
        .bind(Uuid::parse_str(&p.action).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap();
        assert_eq!((row.0.as_str(), row.1.as_str()), ("pending", tool));
        assert_eq!((row.3, row.4), (s.title(), s.summary()));
        // Only the id and the status the person saw: never names or amounts.
        assert_eq!(
            row.2,
            json!({ "id": s.fx.id, "from": before.status }),
            "{tool}"
        );
        assert_eq!(
            state(&s.fx).await,
            before,
            "{tool}: a proposal changes nothing"
        );
        assert_eq!(setup_audit(&s.fx).await.len(), setup_before, "{tool}");
        // The model hears that it was NOT done, and nothing of the order's data.
        let calls = stub::since(stub::count() - 1);
        let told = &calls[0].tool_results()[0];
        assert!(told.contains("NO se ejecutó"), "{tool}: {told}");
        assert!(
            !told.contains(&s.fx.customer_name) && !told.contains(&s.fx.number),
            "{tool}: {told}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_owner_confirms_once_with_the_stock_and_audit_of_the_rest_route() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        // The same order walked to the same point, then moved by the REST route itself.
        let twin = fixture(s.path).await;
        act(&admin().await, &twin.id, s.route)
            .await
            .assert_status(200);
        let twin_after = state(&twin).await;
        let twin_audit = last_audit(&twin).await;

        let before = state(&s.fx).await;
        let p = propose_for(&s).await;
        assert!(!p.action.is_empty(), "{tool}");
        let done = confirm(&s.token, &p.action).await;
        done.assert_status(200);
        assert_eq!(done.body["status"], "confirmed", "{tool}");
        assert_eq!(done.body["resultSummary"], s.result(), "{tool}");
        assert_eq!(pending_status(&p.action).await, "confirmed");

        let after = state(&s.fx).await;
        assert_eq!(after.status, s.after, "{tool}");
        assert_ne!(after, before, "{tool}: the action ran");
        // Identical to the REST route: status, stock, ledger entries and the record audit row.
        assert_eq!(after.status, twin_after.status, "{tool}");
        assert_eq!(after.stock, twin_after.stock, "{tool}");
        assert_eq!(after.ledger, twin_after.ledger, "{tool}");
        assert_eq!(after.audit_rows, before.audit_rows + 1, "{tool}");
        let audit = last_audit(&s.fx).await;
        assert_eq!(
            (&audit.0, &audit.1, &audit.2),
            (&twin_audit.0, &twin_audit.1, &twin_audit.2),
            "{tool}"
        );
        assert_eq!(
            audit.3,
            Some(sub(&s.token)),
            "{tool}: the owner is the actor"
        );

        // One tagged row says where it came from.
        let tagged = setup_audit(&s.fx).await;
        assert_eq!(tagged.len(), 1, "{tool}: {tagged:?}");
        assert_eq!(tagged[0].0, format!("{}_order", s.route), "{tool}");
        assert_eq!(tagged[0].1["initiatedFrom"], "vantios", "{tool}");
        assert_eq!(tagged[0].1["pendingActionId"], p.action, "{tool}");
        assert_eq!(tagged[0].1["status"], s.after, "{tool}");

        // Exactly once: a second confirm and a reject are conflicts that change nothing.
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
        assert_eq!(state(&s.fx).await, after, "{tool}");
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
        assert!(last.starts_with(&s.title()), "{tool}: {last}");
        assert!(last.contains("confirmado por Ana Vos · "), "{tool}: {last}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_order_that_changed_status_after_the_proposal_blocks_the_confirmation() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let p = propose_for(&s).await;
        assert!(!p.action.is_empty(), "{tool}");
        // Somebody else moves the order meanwhile, with the REST route.
        act(&admin().await, &s.fx.id, s.meanwhile)
            .await
            .assert_status(200);
        let before = state(&s.fx).await;
        let tagged = setup_audit(&s.fx).await.len();
        let res = confirm(&s.token, &p.action).await;
        assert_eq!(res.status, 409, "{tool}: {}", res.body);
        assert_eq!(res.body["code"], "ORDER_CHANGED", "{tool}");
        assert_eq!(state(&s.fx).await, before, "{tool}: nothing ran");
        assert_eq!(setup_audit(&s.fx).await.len(), tagged, "{tool}");
        assert_eq!(pending_status(&p.action).await, "pending", "{tool}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_action_grant_or_a_capability_revoked_after_the_proposal_blocks_the_confirmation() {
    for tool in TOOLS {
        let s = scenario(tool).await;
        let p = propose_for(&s).await;
        let before = state(&s.fx).await;
        let tagged = setup_audit(&s.fx).await.len();

        // The admin removes the action's grant from the person's sets.
        set_grants(&s.token, &s.no_grant).await;
        let res = confirm(&s.token, &p.action).await;
        assert_eq!(res.status, 403, "{tool}: {}", res.body);
        assert_eq!(res.body["code"], "AI_ACTION_NOT_GRANTED", "{tool}");
        assert_eq!(state(&s.fx).await, before, "{tool}");
        assert_eq!(pending_status(&p.action).await, "pending", "{tool}");

        // Granted again, but the person lost the capability of the route.
        set_grants(&s.token, &s.without).await;
        let res = confirm(&s.token, &p.action).await;
        assert_eq!(res.status, 403, "{tool}: {}", res.body);
        assert_eq!(res.body["code"], "FORBIDDEN", "{tool}");
        assert_eq!(state(&s.fx).await, before, "{tool}");
        assert_eq!(setup_audit(&s.fx).await.len(), tagged, "{tool}");
        assert_eq!(pending_status(&p.action).await, "pending", "{tool}");

        // Everything back: the same card runs.
        set_grants(&s.token, &s.grants).await;
        confirm(&s.token, &p.action).await.assert_status(200);
        assert_eq!(state(&s.fx).await.status, s.after, "{tool}");
    }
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
    let s = scenario("orders.confirm").await;
    let me = sub(&s.token);
    let refused = |p: &Proposal| {
        assert!(p.action.is_empty());
        assert_eq!(
            p.events[1].data["status"], "error",
            "{:?}",
            p.events[1].data
        );
    };

    // An order that is already confirmed cannot be confirmed (the REST route answers 409).
    let shipped = fixture(&["confirm"]).await;
    give(&shipped, &s.token).await;
    let p = propose(&s.token, "orders.confirm", &json!({ "id": shipped.id })).await;
    refused(&p);
    assert_eq!(
        p.events[1].data["summary"],
        "No se puede confirmar un pedido confirmado: tiene que estar en borrador."
    );
    // An unknown id, a malformed id, and an order the person cannot see (the admin's).
    let p = propose(&s.token, "orders.confirm", &json!({ "id": Uuid::now_v7() })).await;
    refused(&p);
    let p = propose(&s.token, "orders.confirm", &json!({ "id": "no-es-uuid" })).await;
    refused(&p);
    let hidden = fixture(&[]).await;
    let p = propose(&s.token, "orders.confirm", &json!({ "id": hidden.id })).await;
    refused(&p);
    assert_eq!(pending(me).await, 0);

    // Control: the same tool with a valid order stores a card.
    let p = propose_for(&s).await;
    assert!(!p.action.is_empty());
    assert_eq!(pending(me).await, 1);
}

/// «Despachar pedidos» with «Ver los de todos»: VantiOS offers, proposes and ships an order that
/// is not the person's, and proposes neither confirming nor cancelling one.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_dispatcher_who_only_sees_the_orders_ships_and_delivers_them_from_vantios() {
    let mut grants = strings(&[
        "orders:read",
        "orders:view_all",
        "tool.sellium-orders-dispatch:execute",
    ]);
    grants.extend(
        [
            "orders.ship",
            "orders.deliver",
            "orders.confirm",
            "orders.cancel",
        ]
        .map(grant_of),
    );
    let token = user_with(&grants).await;
    let tools = offered(&token).await;
    for tool in ["orders.confirm", "orders.cancel"] {
        assert!(!tools.contains(&tool.to_string()), "{tool}: {tools:?}");
    }
    let fx = fixture(&["confirm"]).await;
    let before = state(&fx).await;
    for (tool, after) in [("orders.ship", "enviado"), ("orders.deliver", "entregado")] {
        assert!(tools.contains(&tool.to_string()), "{tool}: {tools:?}");
        let p = propose(&token, tool, &json!({ "id": fx.id })).await;
        assert!(!p.action.is_empty(), "{tool}");
        confirm(&token, &p.action).await.assert_status(200);
        assert_eq!(state(&fx).await.status, after);
    }
    let done = state(&fx).await;
    assert_eq!(
        (done.stock, done.ledger, done.audit_rows),
        (before.stock, before.ledger, before.audit_rows + 2)
    );
    let draft = fixture(&[]).await;
    let untouched = state(&draft).await;
    for tool in ["orders.confirm", "orders.cancel"] {
        let p = propose(&token, tool, &json!({ "id": draft.id })).await;
        assert!(p.action.is_empty(), "{tool}");
    }
    assert_eq!(state(&draft).await, untouched);
}
