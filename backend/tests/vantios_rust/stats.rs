//! VantiOS statistics tools (T13, S10): `arconte.insights`, `arconte.purchase_prices`,
//! `sellium.panel` and `sellium.sales`. Each is offered only to a caller who could read the same
//! data on screen, and returns numbers computed by SQL inside the tenant (never by the model).
//! The tenants are shared with the other suites, so figures that other data can move are compared
//! as the change the seeded rows caused, or against the REST route of the same screen; the sales
//! figures are exact because the caller's private visibility only reaches the orders it owns.

use chrono::{DateTime, Datelike, Duration, TimeZone, Utc};

use super::*;

fn grants(g: &[&str]) -> Vec<String> {
    g.iter().map(|s| (*s).to_string()).collect()
}

const ARCONTE_READ: [&str; 2] = ["app.arconte:visible", "arconte_documents:read"];

/// The tools a model is offered in one turn of `token`.
pub(crate) async fn offered(token: &str) -> Vec<String> {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let before = stub::count();
    let mut res = post_run(&base_url, ACME, token, &thread, "[[S:plain]] hola", None).await;
    read_events(&mut res, |_| false).await;
    stub::since(before)[0].tools()
}

pub(crate) struct Asked {
    pub events: Vec<Ev>,
    /// The JSON inside the untrusted wrapper, when the tool succeeded.
    pub result: Option<Value>,
    pub raw: String,
}

impl Asked {
    pub fn data(&self) -> &Value {
        self.result
            .as_ref()
            .unwrap_or_else(|| panic!("tool failed: {}", self.raw))
    }
}

/// A turn in which the model calls `tool` with `args` once.
pub(crate) async fn ask(token: &str, tool: &str, args: Value) -> Asked {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let before = stub::count();
    let text = format!("[[S:tool|{tool}|{args}]] dame las cifras");
    let mut res = post_run(&base_url, ACME, token, &thread, &text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let raw = stub::since(before)
        .get(1)
        .and_then(|c| c.tool_results().first().cloned())
        .unwrap_or_default();
    let result = raw
        .strip_prefix("<<<DATO_NO_CONFIABLE")
        .and_then(|r| r.split_once(">>>\n"))
        .and_then(|(_, body)| body.rsplit_once("\n<<<FIN_DATO"))
        .and_then(|(json, _)| serde_json::from_str(json).ok());
    Asked {
        events,
        result,
        raw,
    }
}

pub(crate) fn tool_event<'a>(a: &'a Asked, name: &str) -> &'a Ev {
    a.events
        .iter()
        .find(|e| e.event == name)
        .unwrap_or_else(|| panic!("{name} in {:?}", a.raw))
}

async fn rest(token: &str, path: &str) -> Value {
    let res = call(Method::GET, ACME, path, Some(token), None).await;
    res.assert_status(200);
    res.body
}

/// `"123.45"` as cents; the figures are NUMERIC text, never floats.
fn cents(text: &str) -> i64 {
    let (whole, frac) = text.split_once('.').unwrap_or((text, "0"));
    let frac = format!("{frac:0<2}");
    whole.parse::<i64>().unwrap() * 100 + frac[..2].parse::<i64>().unwrap()
}

// ── Arconte fixtures ───────────────────────────────────────────────────────────────────────────

async fn arconte_doc(
    slug: &str,
    supplier: &str,
    currency: &str,
    total: &str,
    status: &str,
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, supplier_name, \
           document_number, validation, alert_count, human_touched, created_at, document_type, \
           letter, point_of_sale, supplier_tax_id, issue_date, due_date, currency, payment_terms, \
           net_amount, non_taxed_amount, vat_amount, perceptions_amount, total_amount) \
         SELECT $1, t.id, $5, 'upload', $2, $6, '[]'::jsonb, 0, false, now(), \
           'Factura', 'A', '0004', '30-71234567-8', \
           (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, NULL, $3, 'Contado', \
           $4::text::numeric, 0, 0, 0, $4::text::numeric \
         FROM tenants t WHERE t.slug = $7",
    )
    .bind(id)
    .bind(supplier)
    .bind(currency)
    .bind(total)
    .bind(status)
    .bind(Uuid::now_v7().simple().to_string()[20..].to_string())
    .bind(slug)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

async fn add_line(slug: &str, doc: Uuid, n: i32, description: &str, unit_price: &str) {
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, \
           description, quantity, unit, unit_price, amount) \
         SELECT $1, t.id, $2, $3, $4, 2, 'u', $5::text::numeric, $5::text::numeric * 2 \
         FROM tenants t WHERE t.slug = $6",
    )
    .bind(Uuid::now_v7())
    .bind(doc)
    .bind(n)
    .bind(description)
    .bind(unit_price)
    .bind(slug)
    .execute(&sql().await)
    .await
    .unwrap();
}

async fn forget_docs(ids: &[Uuid]) {
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = ANY($1)")
        .bind(ids)
        .execute(&sql().await)
        .await
        .unwrap();
}

// ── Order fixtures ─────────────────────────────────────────────────────────────────────────────

async fn object_id(slug: &str, api_name: &str) -> Uuid {
    sqlx::query_scalar(
        "SELECT o.id FROM object_definitions o JOIN tenants t ON t.id = o.tenant_id \
         WHERE t.slug = $1 AND o.api_name = $2",
    )
    .bind(slug)
    .bind(api_name)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn tenant_of(slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn any_user(slug: &str) -> Uuid {
    sqlx::query_scalar(
        "SELECT u.id FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE t.slug = $1 LIMIT 1",
    )
    .bind(slug)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn product(slug: &str, owner: Uuid) -> Uuid {
    record(
        slug,
        "Product",
        owner,
        Utc::now(),
        json!({"Name": base("Prod "), "priceCents": 100}),
    )
    .await
}

async fn record(
    slug: &str,
    object: &str,
    owner: Uuid,
    created_at: DateTime<Utc>,
    data: Value,
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, created_by, \
           created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5, $6, $6)",
    )
    .bind(id)
    .bind(tenant_of(slug).await)
    .bind(object_id(slug, object).await)
    .bind(data)
    .bind(owner)
    .bind(created_at)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

struct SeedOrder<'a> {
    slug: &'a str,
    owner: Uuid,
    product: Uuid,
    at: DateTime<Utc>,
    status: Option<&'a str>,
    currency: Option<&'a str>,
    /// `(qty, unit price in cents)`.
    lines: &'a [(i32, i64)],
}

async fn order(o: SeedOrder<'_>) -> Uuid {
    let mut data = json!({"Name": base("Ord ")});
    if let Some(s) = o.status {
        data["status"] = json!(s);
    }
    if let Some(c) = o.currency {
        data["currency"] = json!(c);
    }
    let id = record(o.slug, "Order", o.owner, o.at, data).await;
    for (i, (qty, price)) in o.lines.iter().enumerate() {
        sqlx::query(
            "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
               product_object_id, position, qty, unit_price_cents, currency) \
             SELECT $1, o.tenant_id, o.id, o.object_id, p.id, p.object_id, $4, $5, $6, $7 \
             FROM custom_object_records o, custom_object_records p WHERE o.id = $2 AND p.id = $3",
        )
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(o.product)
        .bind(i as i32)
        .bind(*qty)
        .bind(*price)
        // Sold under the default of the time (ARS) when the order named no currency.
        .bind(
            o.currency
                .map(str::trim)
                .filter(|c| !c.is_empty())
                .unwrap_or("ARS"),
        )
        .execute(&sql().await)
        .await
        .unwrap();
    }
    id
}

async fn forget_records(ids: &[Uuid]) {
    sqlx::query("UPDATE custom_object_records SET deleted_at = now() WHERE id = ANY($1)")
        .bind(ids)
        .execute(&sql().await)
        .await
        .unwrap();
}

/// The instant the current Buenos Aires month began (00:00 at UTC-3), as a UTC instant.
fn ba_month_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let ba = now - Duration::hours(3);
    Utc.with_ymd_and_hms(ba.year(), ba.month(), 1, 3, 0, 0)
        .unwrap()
}

fn ba_month(at: DateTime<Utc>) -> String {
    (at - Duration::hours(3)).format("%Y-%m").to_string()
}

// ── Tests ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn each_statistics_tool_is_offered_only_with_its_licence_and_capability() {
    let stats = [
        "arconte.insights",
        "arconte.purchase_prices",
        "arconte.analyze",
        "sellium.panel",
        "sellium.sales",
    ];
    let has = |tools: &[String], name: &str| tools.iter().any(|t| t == name);

    let nobody = offered(&user_with(&[]).await).await;
    for tool in stats {
        assert!(
            !has(&nobody, tool),
            "{tool} for a user with no grants: {nobody:?}"
        );
    }
    let arconte = offered(&user_with(&grants(&ARCONTE_READ)).await).await;
    assert!(
        has(&arconte, "arconte.insights")
            && has(&arconte, "arconte.purchase_prices")
            && has(&arconte, "arconte.analyze")
    );
    assert!(!has(&arconte, "sellium.sales"), "{arconte:?}");
    // The route needs `app.arconte:visible` too, but the catalog only offers on the read grant.
    let orders = offered(&user_with(&grants(&["orders:read"])).await).await;
    assert!(
        has(&orders, "sellium.sales") && has(&orders, "sellium.panel"),
        "{orders:?}"
    );
    assert!(
        !has(&orders, "arconte.insights")
            && !has(&orders, "arconte.purchase_prices")
            && !has(&orders, "arconte.analyze")
    );
    // Orders licence without `orders:read`: the panel (its sections are null) but no sales.
    let panel_only = offered(&user_with(&grants(&["customers:read"])).await).await;
    assert!(has(&panel_only, "sellium.panel") && !has(&panel_only, "sellium.sales"));

    // Without the licences the same grants offer nothing.
    let everything = user_with(&grants(&[
        ARCONTE_READ[0],
        ARCONTE_READ[1],
        "orders:read",
        "tool.chat-console-read:execute",
    ]))
    .await;
    let _arconte = licence_guard::LicenceGuard::new("acme", "arconte");
    let _orders = licence_guard::LicenceGuard::new("acme", "sellium-orders");
    let _chat = licence_guard::LicenceGuard::new("acme", "sellium-chat");
    for module in ["arconte", "sellium-orders"] {
        revoke(module).await;
    }
    let no_arconte_no_orders = offered(&everything).await;
    assert!(
        !has(&no_arconte_no_orders, "arconte.insights"),
        "{no_arconte_no_orders:?}"
    );
    assert!(!has(&no_arconte_no_orders, "arconte.purchase_prices"));
    assert!(!has(&no_arconte_no_orders, "arconte.analyze"));
    assert!(!has(&no_arconte_no_orders, "sellium.sales"));
    assert!(
        has(&no_arconte_no_orders, "sellium.panel"),
        "chat licence still offers the panel"
    );
    revoke("sellium-chat").await;
    let none = offered(&everything).await;
    assert!(!has(&none, "sellium.panel"), "{none:?}");
}

async fn revoke(module: &str) {
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2")
        .bind(tenant_of("acme").await)
        .bind(module)
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_caller_without_the_capability_gets_a_refusal_not_the_numbers() {
    let token = user_with(&grants(&["customers:read"])).await;
    for (tool, args) in [
        ("arconte.insights", json!({"days": 30})),
        ("arconte.purchase_prices", json!({"days": 30})),
        ("arconte.analyze", json!({"group_by": "supplier"})),
        ("sellium.sales", json!({"months": 3})),
    ] {
        let asked = ask(&token, tool, args).await;
        let done = tool_event(&asked, "TOOL_CALL_RESULT");
        assert_eq!(done.data["status"], "error", "{tool}");
        assert!(asked.result.is_none(), "{tool}: {}", asked.raw);
        assert!(
            asked.raw.contains("no tiene permiso"),
            "{tool}: {}",
            asked.raw
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn insights_are_the_rest_figures_moved_by_the_tenants_own_documents() {
    let token = user_with(&grants(&ARCONTE_READ)).await;
    let path = "/api/v1/arconte/insights?days=30";
    let before = ask(&token, "arconte.insights", json!({"days": 30})).await;
    let label = tool_event(&before, "TOOL_CALL_START");
    assert_eq!(label.data["label"], "Calculando estadísticas de Arconte...");
    let before = before.data().clone();

    let supplier = base("Insights ");
    let a = arconte_doc("acme", &supplier, "ARS", "1000.50", "approved").await;
    let b = arconte_doc("acme", &supplier, "ARS", "500.25", "approved").await;
    let c = arconte_doc("acme", &supplier, "USD", "20.00", "approved").await;
    // Another tenant's documents never count here.
    let other = arconte_doc("globex", &supplier, "ARS", "999999.00", "approved").await;

    let after = ask(&token, "arconte.insights", json!({"days": 30})).await;
    let rest_body = rest(&token, path).await;
    let after = after.data().clone();
    // The tool hands over exactly what the screen shows, computed by SQL, plus the count of
    // approved documents (approved or exported).
    let mut without_approved = after.clone();
    without_approved.as_object_mut().unwrap().remove("approved");
    assert_eq!(without_approved, rest_body);
    assert_eq!(
        after["approved"].as_i64().unwrap() - before["approved"].as_i64().unwrap(),
        3
    );
    let delta = |key: &str| after[key].as_i64().unwrap() - before[key].as_i64().unwrap();
    assert_eq!(delta("received"), 3, "the globex document is not counted");
    assert_eq!(delta("read"), 3);
    let amount = |v: &Value, currency: &str| {
        v["totals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["key"] == currency)
            .and_then(|t| t["amount"].as_str().map(cents))
            .unwrap_or(0)
    };
    assert_eq!(amount(&after, "ARS") - amount(&before, "ARS"), 150_075);
    assert_eq!(amount(&after, "USD") - amount(&before, "USD"), 2_000);
    // Never an f64: the amounts are decimal strings.
    assert!(after["amountProcessed"].is_string());

    // 60 days is allowed, 45 is not.
    let wide = ask(&token, "arconte.insights", json!({"days": 60})).await;
    assert_eq!(wide.data()["days"], 60);
    let bad = ask(&token, "arconte.insights", json!({"days": 45})).await;
    assert_eq!(tool_event(&bad, "TOOL_CALL_RESULT").data["status"], "error");
    assert!(bad.raw.contains("30, 60, 90 o 365"), "{}", bad.raw);
    forget_docs(&[a, b, c, other]).await;
}

async fn set_created_at(id: Uuid, at: DateTime<Utc>) {
    sqlx::query("UPDATE arconte_documents SET created_at = $2 WHERE id = $1")
        .bind(id)
        .bind(at)
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn insights_count_approved_and_filter_by_calendar_month_in_buenos_aires() {
    let token = user_with(&grants(&ARCONTE_READ)).await;
    // March 2012: Buenos Aires is UTC-3 all year (no daylight saving), so the month runs from
    // 2012-03-01T03:00Z to 2012-04-01T03:00Z. The shared tenant is compared as a before/after delta.
    let args = json!({"mes": "2012-03"});
    let before = ask(&token, "arconte.insights", args.clone()).await;
    let before = before.data().clone();
    assert_eq!(before["month"], "2012-03");
    assert_eq!(before["firstDay"], "2012-03-01");
    assert_eq!(before["lastDay"], "2012-03-31");

    let supplier = base("Mes ");
    let at = |m: u32, d: u32, h: u32, mi: u32, s: u32| {
        Utc.with_ymd_and_hms(2012, m, d, h, mi, s).unwrap()
    };
    let mut ids = Vec::new();
    // (created_at, status, total, counts in March?)
    for (when, status, total) in [
        (at(2, 29, 2, 59, 59), "approved", "1.00"), // 2012-03-01 02:59:59Z = 23:59:59 on Feb 29 in BA
        (at(3, 1, 3, 0, 0), "approved", "100.00"),  // first instant of March in BA
        (at(3, 15, 12, 0, 0), "exported", "50.50"),
        (at(3, 15, 13, 0, 0), "review", "7.00"),
        (at(3, 15, 14, 0, 0), "error", "7.00"),
        (at(4, 1, 2, 59, 59), "approved", "10.00"), // 23:59:59 on Mar 31 in BA: still March
        (at(4, 1, 3, 0, 0), "approved", "1000.00"), // first instant of April in BA
    ] {
        let id = arconte_doc("acme", &supplier, "ARS", total, status).await;
        set_created_at(id, when).await;
        ids.push(id);
    }
    let foreign = arconte_doc("globex", &supplier, "ARS", "999999.00", "approved").await;
    set_created_at(foreign, at(3, 15, 12, 0, 0)).await;
    ids.push(foreign);

    let after = ask(&token, "arconte.insights", args).await;
    let after = after.data().clone();
    let delta = |key: &str| after[key].as_i64().unwrap() - before[key].as_i64().unwrap();
    assert_eq!(
        delta("received"),
        5,
        "only the five March documents of this tenant"
    );
    assert_eq!(delta("read"), 4);
    assert_eq!(
        delta("approved"),
        3,
        "approved or exported, the boundaries decide the month"
    );
    assert_eq!(delta("waiting"), 1);
    assert_eq!(delta("failed"), 1);
    let ars = |v: &Value| {
        v["totals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["key"] == "ARS")
            .and_then(|t| t["amount"].as_str().map(cents))
            .unwrap_or(0)
    };
    assert_eq!(ars(&after) - ars(&before), 16_050);
    let status = |v: &Value, k: &str| {
        v["byStatus"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["key"] == k)
            .unwrap()["total"]
            .as_i64()
            .unwrap()
    };
    assert_eq!(status(&after, "approved") - status(&before, "approved"), 2);
    assert_eq!(status(&after, "exported") - status(&before, "exported"), 1);

    // Months in other years or out of range are refused; days and month never combine.
    for bad in [
        json!({"mes": "2012-13"}),
        json!({"mes": "marzo"}),
        json!({"mes": "2012-03", "days": 30}),
    ] {
        let asked = ask(&token, "arconte.insights", bad.clone()).await;
        assert_eq!(
            tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
            "error",
            "{bad}"
        );
        assert!(asked.result.is_none(), "{bad}");
    }
    // A month without documents is zeros, not an error.
    let empty = ask(&token, "arconte.insights", json!({"mes": "2012-02"})).await;
    let feb = empty.data()["received"].as_i64().unwrap();
    assert!(feb >= 1, "the Feb 29 document counts in February");
    forget_docs(&ids).await;
}

async fn make_credit_note(id: Uuid) {
    sqlx::query("UPDATE arconte_documents SET document_type = 'NotaCredito' WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn forget_currency(id: Uuid) {
    sqlx::query("UPDATE arconte_documents SET currency = NULL WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_month_and_the_analysis_subtract_credit_notes_and_keep_no_currency_apart() {
    let token = user_with(&grants(&ARCONTE_READ)).await;
    let month = json!({"mes": "2011-04"});
    let before = ask(&token, "arconte.insights", month.clone()).await;
    let before = before.data().clone();

    let supplier = base("Nota ");
    let invoice = arconte_doc("acme", &supplier, "ARS", "1000.00", "approved").await;
    let positive = arconte_doc("acme", &supplier, "ARS", "100.00", "approved").await;
    let negative = arconte_doc("acme", &supplier, "ARS", "-50.00", "exported").await;
    let unknown = arconte_doc("acme", &supplier, "ARS", "70.00", "approved").await;
    make_credit_note(positive).await;
    make_credit_note(negative).await;
    forget_currency(unknown).await;
    let ids = [invoice, positive, negative, unknown];
    let at = Utc.with_ymd_and_hms(2011, 4, 15, 12, 0, 0).unwrap();
    for id in ids {
        set_created_at(id, at).await;
    }

    let after = ask(&token, "arconte.insights", month).await;
    let after = after.data().clone();
    let amount = |v: &Value, list: &str, key: &str| {
        v[list]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["key"] == key)
            .and_then(|t| t["amount"].as_str().map(cents))
            .unwrap_or(0)
    };
    let delta = |key: &str| amount(&after, "totals", key) - amount(&before, "totals", key);
    assert_eq!(delta("ARS"), 85_000);
    assert_eq!(delta("Sin moneda"), 7_000);
    assert_eq!(amount(&after, "topSuppliers", &supplier), 85_000);

    let analysis = ask(
        &token,
        "arconte.analyze",
        json!({"group_by": "supplier", "supplier": supplier, "from": "2000-01-01"}),
    )
    .await;
    let rows = analysis.data()["resultados"].as_array().unwrap().clone();
    let row = |currency: &str| {
        rows.iter()
            .find(|r| r["moneda"] == currency)
            .unwrap_or_else(|| panic!("{currency} in {rows:?}"))
            .clone()
    };
    assert_eq!(row("ARS")["total"], "850.00");
    assert_eq!(row("ARS")["documentos"], 3);
    assert_eq!(row("ARS")["promedio"], "283.33");
    assert_eq!(row("Sin moneda")["total"], "70.00");
    assert_eq!(analysis.data()["totales_por_moneda"][0]["total"], "850.00");

    let pesos = ask(
        &token,
        "arconte.analyze",
        json!({"group_by": "supplier", "supplier": supplier, "currency": "ARS", "from": "2000-01-01"}),
    )
    .await;
    assert_eq!(pesos.data()["total_documentos"], 3);
    let item = base("Tornillos ");
    add_line("acme", invoice, 1, &item, "30").await;
    add_line("acme", positive, 1, &item, "10").await;
    add_line("acme", negative, 1, &item, "-4").await;
    let discount = base("Descuento ");
    add_line("acme", invoice, 2, &discount, "-3").await;
    let by_item = ask(
        &token,
        "arconte.analyze",
        json!({"group_by": "item", "supplier": supplier, "from": "2000-01-01"}),
    )
    .await;
    let rows = by_item.data()["resultados"].as_array().unwrap().clone();
    assert_eq!(rows.len(), 2, "{rows:?}");
    // 2 x 30 bought, 2 x 10 and 2 x 4 given back; the discount of an invoice still subtracts.
    assert_eq!(rows[0]["total"], "32.00");
    assert_eq!(rows[0]["cantidad"], "-2.00");
    assert_eq!(rows[1]["total"], "-6.00");
    forget_docs(&ids).await;

    // The lines of a credit note say which way it goes, whatever its stored total says.
    let supplier = base("Signo ");
    let negative_total = arconte_doc("acme", &supplier, "ARS", "-100.00", "approved").await;
    let no_total = arconte_doc("acme", &supplier, "ARS", "1.00", "approved").await;
    let discounted = arconte_doc("acme", &supplier, "ARS", "-90.00", "approved").await;
    let ids = [negative_total, no_total, discounted];
    for id in ids {
        make_credit_note(id).await;
    }
    sqlx::query("UPDATE arconte_documents SET total_amount = NULL WHERE id = $1")
        .bind(no_total)
        .execute(&sql().await)
        .await
        .unwrap();
    let [positive, negative, goods, discount] =
        ["Positiva ", "Negativa ", "Mercadería ", "Bonificación "].map(base);
    add_line("acme", negative_total, 1, &positive, "50").await;
    add_line("acme", no_total, 1, &negative, "-30").await;
    add_line("acme", discounted, 1, &goods, "50").await;
    add_line("acme", discounted, 2, &discount, "-5").await;
    let by_item = ask(
        &token,
        "arconte.analyze",
        json!({"group_by": "item", "supplier": supplier, "from": "2000-01-01"}),
    )
    .await;
    let rows = by_item.data()["resultados"].as_array().unwrap().clone();
    let total = |item: &str| {
        rows.iter()
            .find(|r| r.to_string().contains(item))
            .unwrap_or_else(|| panic!("{item} in {rows:?}"))["total"]
            .clone()
    };
    assert_eq!(total(&positive), "-100.00");
    assert_eq!(total(&negative), "-60.00");
    assert_eq!(total(&goods), "-100.00");
    assert_eq!(total(&discount), "10.00");
    forget_docs(&ids).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_document_tools_give_the_total_of_a_credit_note_negative() {
    let supplier = base("Signo doc ");
    let positive = arconte_doc("acme", &supplier, "ARS", "1210.50", "review").await;
    let negative = arconte_doc("acme", &supplier, "ARS", "-80.00", "review").await;
    make_credit_note(positive).await;
    make_credit_note(negative).await;
    let invoice = arconte_doc("acme", &supplier, "ARS", "10.00", "review").await;
    let expected = [
        (positive, "NotaCredito", "-1210.50"),
        (negative, "NotaCredito", "-80.00"),
        (invoice, "Factura", "10.00"),
    ];
    let whole = user_with(&grants(&ARCONTE_READ)).await;
    let listed = ask(&whole, "arconte.list_docs", json!({"search": supplier})).await;
    let docs = listed.data()["documentos"].as_array().unwrap().clone();
    for (id, kind, total) in expected {
        let row = docs.iter().find(|d| d["id"] == id.to_string()).unwrap();
        assert_eq!(row["tipo"], kind, "{row}");
        assert_eq!(row["total"], total, "{row}");
        let got = ask(&whole, "arconte.get_doc", json!({"id": id})).await;
        assert_eq!(got.data()["total"], total, "{}", got.raw);
    }

    // Without the type the person cannot be told it is a credit note, not even by the sign.
    let part = arconte_reader_with_fields(&["supplierName", "totalAmount", "currency"]).await;
    let listed = ask(&part, "arconte.list_docs", json!({"search": supplier})).await;
    let docs = listed.data()["documentos"].as_array().unwrap().clone();
    let row = docs
        .iter()
        .find(|d| d["id"] == positive.to_string())
        .unwrap();
    assert!(row["tipo"].is_null(), "{row}");
    assert_eq!(row["total"], "1210.50");
    let got = ask(&part, "arconte.get_doc", json!({"id": positive})).await;
    assert_eq!(got.data()["total"], "1210.50");
    forget_docs(&[positive, negative, invoice]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn purchase_prices_are_the_rest_lines_capped_and_the_cap_is_said() {
    let token = user_with(&grants(&ARCONTE_READ)).await;
    let supplier = base("Precios ");
    let doc = arconte_doc("acme", &supplier, "ARS", "100.00", "approved").await;
    for n in 1..=55 {
        add_line("acme", doc, n, &format!("Insumo {n}"), "12.5000").await;
    }
    // A draft document and another tenant's never show up.
    let draft = arconte_doc("acme", &supplier, "ARS", "1.00", "review").await;
    add_line("acme", draft, 1, "No aprobado", "1").await;
    let foreign = arconte_doc("globex", &supplier, "ARS", "1.00", "approved").await;
    add_line("globex", foreign, 1, "De otro cliente", "1").await;

    let asked = ask(
        &token,
        "arconte.purchase_prices",
        json!({"days": 30, "supplier": supplier.to_uppercase()}),
    )
    .await;
    assert_eq!(
        tool_event(&asked, "TOOL_CALL_START").data["label"],
        "Revisando precios de compra..."
    );
    let data = asked.data();
    assert_eq!(data["total_lineas"], 55);
    assert_eq!(data["mostradas"], 50);
    assert!(
        data["nota"].as_str().unwrap().contains("50 de 55"),
        "{}",
        data["nota"]
    );
    let lines = data["lineas"].as_array().unwrap();
    assert_eq!(lines.len(), 50);
    assert!(lines.iter().all(|l| l["proveedor"] == supplier.as_str()));
    assert!(lines.iter().all(|l| l["descripcion"] != "No aprobado"));
    // The screen's own lines, same order, money as text with its scale.
    let screen = rest(&token, "/api/v1/arconte/purchase-prices?days=30").await;
    let mine: Vec<&Value> = screen["lines"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|l| l["supplierName"] == supplier.as_str())
        .collect();
    assert_eq!(mine.len(), 55);
    for (tool, screen) in lines.iter().zip(&mine) {
        for (spanish, english) in [
            ("codigo", "code"),
            ("fecha", "issueDate"),
            ("moneda", "currency"),
            ("descripcion", "description"),
            ("cantidad", "quantity"),
            ("unidad", "unit"),
            ("precio_unitario", "unitPrice"),
            ("importe", "amount"),
        ] {
            assert_eq!(tool[spanish], screen[english], "{spanish}");
        }
    }
    assert_eq!(lines[0]["precio_unitario"], "12.5000");
    forget_docs(&[doc, draft, foreign]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_old_supplier_outside_the_newest_2000_lines_is_still_found() {
    let token = user_with(&grants(&ARCONTE_READ)).await;
    let recent = base("Reciente ");
    let old = base("Antiguo ");
    let busy = arconte_doc("acme", &recent, "ARS", "1.00", "approved").await;
    // 2100 newer lines: the old supplier's one line is beyond the 2000 the screen reads.
    let ids: Vec<Uuid> = (0..2100).map(|_| Uuid::now_v7()).collect();
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, \
           description, quantity, unit, unit_price, amount) \
         SELECT u, d.tenant_id, d.id, n::int, 'Relleno ' || n, 1, 'u', 1, 1 \
         FROM unnest($1::uuid[]) WITH ORDINALITY AS t(u, n), arconte_documents d WHERE d.id = $2",
    )
    .bind(&ids)
    .bind(busy)
    .execute(&sql().await)
    .await
    .unwrap();
    let ancient = arconte_doc("acme", &old, "ARS", "5.00", "approved").await;
    add_line("acme", ancient, 1, "Insumo antiguo", "9.0000").await;
    sqlx::query("UPDATE arconte_documents SET issue_date = issue_date - 60 WHERE id = $1")
        .bind(ancient)
        .execute(&sql().await)
        .await
        .unwrap();

    // The premise: the screen's 2000 newest lines do not reach it.
    let screen = rest(&token, "/api/v1/arconte/purchase-prices?days=365").await;
    assert_eq!(screen["lines"].as_array().unwrap().len(), 2000);
    assert!(
        screen["lines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|l| l["supplierName"] != old.as_str())
    );

    // The tool filters in SQL before the limit, case-insensitively.
    let asked = ask(
        &token,
        "arconte.purchase_prices",
        json!({"days": 365, "supplier": old.to_uppercase()}),
    )
    .await;
    let data = asked.data();
    assert_eq!(data["total_lineas"], 1, "{data}");
    assert_eq!(data["lineas"][0]["descripcion"], "Insumo antiguo");
    assert_eq!(data["lineas"][0]["proveedor"], old.as_str());
    // A search is taken literally: `%` is not a wildcard.
    let none = ask(
        &token,
        "arconte.purchase_prices",
        json!({"days": 365, "supplier": "%"}),
    )
    .await;
    assert_eq!(none.data()["total_lineas"], 0);
    forget_docs(&[busy, ancient]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_sellium_panel_tool_is_the_rest_panel_with_the_same_nulls() {
    let admin_token = admin().await;
    let orders_only = user_with(&grants(&["orders:read"])).await;
    for token in [&admin_token, &orders_only] {
        let asked = ask(token, "sellium.panel", json!({})).await;
        assert_eq!(
            tool_event(&asked, "TOOL_CALL_START").data["label"],
            "Mirando el panel de Sellium..."
        );
        let screen = rest(token, "/api/v1/sellium/panel").await;
        assert_eq!(asked.data(), &screen);
    }
    let seen = ask(&orders_only, "sellium.panel", json!({})).await;
    for key in [
        "chat",
        "customersTotal",
        "productsActive",
        "lowStockProducts",
    ] {
        assert_eq!(seen.data()[key], Value::Null, "{key}");
    }
    assert!(seen.data()["ordersToConfirm"].is_i64());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn sales_sum_only_the_orders_the_caller_can_see_by_buenos_aires_month_and_by_status() {
    let admin_id = sub(&admin().await);
    let seller = user_with(&grants(&["orders:read"])).await;
    let seller_id = sub(&seller);
    let other_seller = user_with(&grants(&["orders:read"])).await;

    let now = Utc::now();
    let start = ba_month_start(now);
    // One second before the boundary is still last month in Buenos Aires (UTC-3), though in UTC
    // it already is the 1st of this month.
    let last_instant_of_previous = start - Duration::seconds(1);
    let (cur, prev) = (ba_month(start), ba_month(last_instant_of_previous));
    assert_ne!(cur, prev);

    let mine = product("acme", seller_id).await;
    let theirs = product("acme", admin_id).await;
    let globex_user = any_user("globex").await;
    let foreign_product = product("globex", globex_user).await;
    let mut ids = vec![mine, theirs, foreign_product];
    let base_order = |at, status, currency, lines| SeedOrder {
        slug: "acme",
        owner: seller_id,
        product: mine,
        at,
        status,
        currency,
        lines,
    };
    // This month (the boundary instant included): 2 x 15.00 + 1 x 2.50 = 32.50 ARS, confirmed.
    ids.push(
        order(base_order(
            start,
            Some("confirmado"),
            Some("ARS"),
            &[(2, 1500), (1, 250)],
        ))
        .await,
    );
    // Last month in Buenos Aires: 100.00 ARS delivered; and 4 x 25.00 + 1 x 0.01 = 100.01 USD.
    ids.push(
        order(base_order(
            last_instant_of_previous,
            Some("entregado"),
            Some("ARS"),
            &[(1, 10_000)],
        ))
        .await,
    );
    ids.push(
        order(base_order(
            last_instant_of_previous,
            Some("confirmado"),
            Some("USD"),
            &[(4, 2500), (1, 1)],
        ))
        .await,
    );
    // Cancelled: no sale by month, listed by status (999.99).
    ids.push(
        order(base_order(
            start + Duration::seconds(5),
            Some("cancelado"),
            Some("ARS"),
            &[(1, 99_999)],
        ))
        .await,
    );
    // No status (a draft) and no lines: counted, adds 0.00.
    ids.push(
        order(base_order(
            start + Duration::seconds(6),
            None,
            Some("ARS"),
            &[],
        ))
        .await,
    );
    // Two months back: outside a 2-month window.
    let old = start - Duration::days(40);
    ids.push(
        order(base_order(
            old,
            Some("confirmado"),
            Some("ARS"),
            &[(1, 50_000)],
        ))
        .await,
    );
    // Not the seller's: the admin's (private OWD) and another tenant's.
    ids.push(
        order(SeedOrder {
            owner: admin_id,
            product: theirs,
            ..base_order(start, Some("confirmado"), Some("ARS"), &[(1, 777_700)])
        })
        .await,
    );
    ids.push(
        order(SeedOrder {
            slug: "globex",
            owner: globex_user,
            product: foreign_product,
            ..base_order(start, Some("confirmado"), Some("ARS"), &[(1, 555_500)])
        })
        .await,
    );

    let by_month = ask(
        &seller,
        "sellium.sales",
        json!({"months": 2, "group_by": "month"}),
    )
    .await;
    assert_eq!(
        tool_event(&by_month, "TOOL_CALL_START").data["label"],
        "Calculando ventas de Sellium..."
    );
    let rows = by_month.data()["resultados"].as_array().unwrap().clone();
    let expected = [
        (&prev, "ARS", 1, "100.00"),
        (&prev, "USD", 1, "100.01"),
        (&cur, "ARS", 2, "32.50"),
    ];
    assert_eq!(rows.len(), expected.len(), "{rows:?}");
    for (row, (month, currency, orders, total)) in rows.iter().zip(expected) {
        assert_eq!(
            (
                row["mes"].as_str().unwrap(),
                row["moneda"].as_str().unwrap(),
                row["pedidos"].as_i64().unwrap(),
                row["total"].as_str().unwrap()
            ),
            (month.as_str(), currency, orders, total)
        );
    }

    // A one-month window leaves last month out; the default is 6 months and by month.
    let one = ask(&seller, "sellium.sales", json!({"months": 1})).await;
    let one_rows = one.data()["resultados"].as_array().unwrap().clone();
    assert_eq!(one_rows.len(), 1);
    assert_eq!(one_rows[0]["mes"], cur.as_str());
    let wide = ask(&seller, "sellium.sales", json!({})).await;
    assert_eq!(wide.data()["meses"], 6);
    assert_eq!(
        wide.data()["resultados"].as_array().unwrap().len(),
        4,
        "{}",
        wide.raw
    );

    let by_status = ask(
        &seller,
        "sellium.sales",
        json!({"months": 2, "group_by": "status"}),
    )
    .await;
    let rows: Vec<(String, String, i64, String)> = by_status.data()["resultados"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["estado"].as_str().unwrap().to_string(),
                r["moneda"].as_str().unwrap().to_string(),
                r["pedidos"].as_i64().unwrap(),
                r["total"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    let want = [
        ("Borrador", "ARS", 1, "0.00"),
        ("Cancelado", "ARS", 1, "999.99"),
        ("Confirmado", "ARS", 1, "32.50"),
        ("Confirmado", "USD", 1, "100.01"),
        ("Entregado", "ARS", 1, "100.00"),
    ];
    let want: Vec<_> = want
        .iter()
        .map(|(a, b, c, d)| ((*a).to_string(), (*b).to_string(), *c, (*d).to_string()))
        .collect();
    assert_eq!(rows, want);

    // A caller who owns none of them (private visibility) sums nothing.
    let none = ask(&other_seller, "sellium.sales", json!({"months": 2})).await;
    assert_eq!(none.data()["resultados"], json!([]));

    // The admin sees every order of the tenant: at least the seller's plus their own 7777.00,
    // never the other tenant's 5555.00 (checked by the exact delta of the status rows).
    let seen = ask(
        &admin().await,
        "sellium.sales",
        json!({"months": 1, "group_by": "status"}),
    )
    .await;
    let confirmed_ars = seen.data()["resultados"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["estado"] == "Confirmado" && r["moneda"] == "ARS")
        .map_or(0, |r| cents(r["total"].as_str().unwrap()));
    assert!(confirmed_ars >= 3_250 + 777_700, "{confirmed_ars}");

    // Arguments out of range are refused, never clamped silently.
    for bad in [
        json!({"months": 0}),
        json!({"months": 13}),
        json!({"group_by": "hour"}),
    ] {
        let asked = ask(&seller, "sellium.sales", bad.clone()).await;
        assert_eq!(
            tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
            "error",
            "{bad}"
        );
    }
    forget_records(&ids).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_sold_line_keeps_its_currency_when_the_tenants_default_changes() {
    let pool = sql().await;
    let tenant = tenant_of("acme").await;
    let previous: Option<String> =
        sqlx::query_scalar("SELECT default_currency FROM tenant_settings WHERE tenant_id = $1")
            .bind(tenant)
            .fetch_optional(&pool)
            .await
            .unwrap();
    let set_default = |currency: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
                 ON CONFLICT (tenant_id) DO UPDATE SET default_currency = $2",
            )
            .bind(tenant)
            .bind(currency)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    let seller = user_with(&grants(&["orders:read", "products:read"])).await;
    let seller_id = sub(&seller);
    let p = product("acme", seller_id).await;
    let now = ba_month_start(Utc::now()) + Duration::seconds(30);
    let make = |currency, lines| SeedOrder {
        slug: "acme",
        owner: seller_id,
        product: p,
        at: now,
        status: Some("confirmado"),
        currency,
        lines,
    };
    // 30.00 without currency, 10.00 in USD, 5.00 with a blank currency (also "none").
    let ids = vec![
        p,
        order(make(None, &[(2, 1500)])).await,
        order(make(Some("USD"), &[(1, 1000)])).await,
        order(make(Some("  "), &[(1, 500)])).await,
        // No lines: nothing sold yet, so it follows the default of today.
        order(make(None, &[])).await,
    ];
    let rows = |a: &Asked, key: &str, expected: &str| -> Vec<(String, i64, String)> {
        a.data()["resultados"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                assert_eq!(r[key], expected, "{}", a.raw);
                (
                    r["moneda"]
                        .as_str()
                        .expect("never a null currency")
                        .to_string(),
                    r["pedidos"].as_i64().unwrap(),
                    r["total"].as_str().unwrap().to_string(),
                )
            })
            .collect()
    };

    // Default ARS: the two orders sold without a currency are ARS, and the empty one counts there.
    set_default("ARS").await;
    let ars = ask(&seller, "sellium.sales", json!({"months": 1})).await;
    assert_eq!(
        rows(&ars, "mes", &ba_month(now)),
        [
            ("ARS".to_string(), 3, "35.00".to_string()),
            ("USD".to_string(), 1, "10.00".to_string())
        ],
        "{}",
        ars.raw
    );
    // Default USD (Setup › Moneda): what was sold stays in pesos; only the empty order moves.
    // Nothing is left under a null currency, by month or by status.
    set_default("USD").await;
    let usd = ask(&seller, "sellium.sales", json!({"months": 1})).await;
    let frozen = [
        ("ARS".to_string(), 2, "35.00".to_string()),
        ("USD".to_string(), 2, "10.00".to_string()),
    ];
    assert_eq!(rows(&usd, "mes", &ba_month(now)), frozen, "{}", usd.raw);
    let by_status = ask(
        &seller,
        "sellium.sales",
        json!({"months": 1, "group_by": "status"}),
    )
    .await;
    assert_eq!(
        rows(&by_status, "estado", "Confirmado"),
        frozen,
        "{}",
        by_status.raw
    );
    // An old mixed order counts in each of its currencies, never as one sum.
    let p2 = ids[0];
    let mixed = order(SeedOrder {
        product: p2,
        ..make(None, &[(1, 200)])
    })
    .await;
    sqlx::query("UPDATE order_items SET currency = 'USD', position = 1 WHERE order_id = $1")
        .bind(mixed)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
           product_object_id, position, qty, unit_price_cents, currency) \
         SELECT $1, tenant_id, order_id, order_object_id, product_id, product_object_id, 0, 1, \
           300, 'ARS' FROM order_items WHERE order_id = $2",
    )
    .bind(Uuid::now_v7())
    .bind(mixed)
    .execute(&pool)
    .await
    .unwrap();
    let both = ask(&seller, "sellium.sales", json!({"months": 1})).await;
    assert_eq!(
        rows(&both, "mes", &ba_month(now)),
        [
            ("ARS".to_string(), 3, "38.00".to_string()),
            ("USD".to_string(), 3, "12.00".to_string())
        ],
        "{}",
        both.raw
    );
    // Amounts of different currencies are never ranked against each other: the limit of a
    // ranking is per currency, so the larger figures of one do not push the other out.
    let top = ask(
        &seller,
        "sellium.sales",
        json!({"months": 1, "group_by": "product", "limit": 1}),
    )
    .await;
    let currencies: Vec<&str> = top.data()["resultados"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["moneda"].as_str().unwrap())
        .collect();
    assert_eq!(currencies, ["ARS", "USD"], "{}", top.raw);
    // The mixed order is in both rows and is still one order: five in all.
    assert!(both.raw.contains("5 pedidos"), "{}", both.raw);
    forget_records(&[mixed]).await;
    assert!(!usd.raw.contains("null"), "{}", usd.raw);

    match previous {
        Some(c) => {
            sqlx::query("UPDATE tenant_settings SET default_currency = $2 WHERE tenant_id = $1")
                .bind(tenant)
                .bind(c)
                .execute(&pool)
                .await
                .unwrap();
        }
        None => {
            sqlx::query("UPDATE tenant_settings SET default_currency = 'ARS' WHERE tenant_id = $1")
                .bind(tenant)
                .execute(&pool)
                .await
                .unwrap();
        }
    }
    forget_records(&ids).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn another_tenants_orders_never_move_the_sales() {
    // Another tenant's order, alone, never moves the acme figures.
    let admin_token = admin().await;
    let args = json!({"months": 1, "group_by": "status"});
    let before = ask(&admin_token, "sellium.sales", args.clone())
        .await
        .data()
        .clone();
    let globex_user = any_user("globex").await;
    let p = product("globex", globex_user).await;
    let o = order(SeedOrder {
        slug: "globex",
        owner: globex_user,
        product: p,
        at: Utc::now(),
        status: Some("confirmado"),
        currency: Some("ARS"),
        lines: &[(1, 123_456_789)],
    })
    .await;
    let after = ask(&admin_token, "sellium.sales", args)
        .await
        .data()
        .clone();
    assert_eq!(before["resultados"], after["resultados"]);
    forget_records(&[p, o]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_sales_query_reads_records_and_order_lines_by_index() {
    use vantegrate_core_store::sellium_panel::{SALES_TIMEZONE, SalesGroup, sales_report_sql};
    let pool = sql().await;
    let order = object_id("acme", "Order").await;
    let tenant = tenant_of("acme").await;
    let product_object = object_id("acme", "Product").await;
    let owner = any_user("acme").await;
    for group in [SalesGroup::Month, SalesGroup::Status] {
        // The plan is priced from the table statistics, and on the handful of rows the suites
        // leave behind the planner legitimately prefers a tenant-only scan of
        // `order_items_product_idx` (every line of the tenant is 26 rows) over the
        // `order_id` index: ANALYZE alone does not make that choice deterministic. So the
        // transaction first gives the tenant a realistic distribution (1500 orders of 4 lines
        // over 200 products), where reading every line of the tenant for each order is
        // clearly the worse plan, and gathers statistics on it. The transaction is never
        // committed: the rows and the statistics vanish with it and no other test sees them.
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, \
               created_by, created_at, updated_at) \
             SELECT gen_random_uuid(), $1, $2, \
               jsonb_build_object('Name', 'perf ' || g, 'status', 'confirmado'), $3, $3, now(), now() \
             FROM generate_series(1, 1500) g",
        )
        .bind(tenant)
        .bind(order)
        .bind(owner)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, \
               created_by, created_at, updated_at) \
             SELECT gen_random_uuid(), $1, $2, \
               jsonb_build_object('Name', 'perf ' || g, 'priceCents', 100), $3, $3, now(), now() \
             FROM generate_series(1, 200) g",
        )
        .bind(tenant)
        .bind(product_object)
        .bind(owner)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
               product_object_id, position, qty, unit_price_cents, currency) \
             SELECT gen_random_uuid(), o.tenant_id, o.id, o.object_id, p.id, p.object_id, pos, 1, 100, 'ARS' \
             FROM (SELECT id, tenant_id, object_id, row_number() OVER (ORDER BY id) AS n \
                   FROM custom_object_records \
                   WHERE tenant_id = $1 AND object_id = $2 AND data ->> 'Name' LIKE 'perf %') o \
             CROSS JOIN generate_series(0, 3) pos \
             JOIN (SELECT id, object_id, row_number() OVER (ORDER BY id) AS n \
                   FROM custom_object_records \
                   WHERE tenant_id = $1 AND object_id = $3 AND data ->> 'Name' LIKE 'perf %') p \
               ON p.n = (o.n * 4 + pos) % 200 + 1",
        )
        .bind(tenant)
        .bind(order)
        .bind(product_object)
        .execute(&mut *tx)
        .await
        .unwrap();
        for table in ["custom_object_records", "order_items"] {
            sqlx::query(&format!("ANALYZE {table}"))
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        // Tiny fixture tables make a sequential scan the cheapest plan; what matters is that the
        // indexes are usable for the shape of the filters.
        sqlx::query("SET LOCAL enable_seqscan = off")
            .execute(&mut *tx)
            .await
            .unwrap();
        let plan: Vec<(String,)> = sqlx::query_as(&format!("EXPLAIN {}", sales_report_sql(group)))
            .bind(order)
            .bind(None::<Uuid>)
            .bind(false)
            .bind("private")
            .bind(Utc::now())
            .bind(6_i32)
            .bind(SALES_TIMEZONE)
            .bind(tenant)
            .bind("ARS")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
        let plan: String = plan.into_iter().map(|r| r.0).collect::<Vec<_>>().join("\n");
        println!("EXPLAIN ({group:?}):\n{plan}");
        // Whatever the access path the planner prefers at this size (index or bitmap scan), both
        // tables are read through one of their indexes.
        assert!(!plan.contains("Seq Scan"), "{plan}");
        assert!(plan.contains("custom_object_records_"), "{plan}");
        // What matters for the order lines is that the index narrows them to ONE order: the
        // `order_id` condition is an Index Cond. `order_items_product_idx` (tenant_id,
        // product_id) can also serve a scan with `tenant_id` alone, which reads every line of the
        // tenant and filters afterwards; there `order_id` shows up only as a Filter. Which of the
        // two indexes the planner names is not the property, so the name is not asserted.
        // (Tenant-only is no longer a contender at the distribution loaded above.)
        assert!(
            plan.lines()
                .any(|l| l.trim_start().starts_with("Index Cond:") && l.contains("order_id")),
            "{plan}"
        );
    }
}

// ── Field-level security of the Arconte read tools (arconte-field-permissions T1, S2) ─────────

/// A VantiOS user who reads Arconte documents and holds exactly these field grants.
async fn arconte_reader_with_fields(fields: &[&str]) -> String {
    let mut all = vec![
        USE.to_string(),
        "tool.vantios-arconte-read:execute".to_string(),
        "app.arconte:visible".to_string(),
        "arconte_documents:read".to_string(),
    ];
    all.extend(fields.iter().map(|f| format!("arconte_documents.{f}:read")));
    user_with_exact(&all).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_arconte_read_tools_leave_out_what_the_person_cannot_read() {
    let supplier = base("Fls ");
    let id = arconte_doc("acme", &supplier, "ARS", "1210.50", "review").await;
    add_line("acme", id, 1, "Item reservado", "100.00").await;
    let quoted = json!([
        {"code": "SUPPLIER_TAX_ID", "severity": "ERROR", "field": "supplierTaxId",
         "message": "El CUIT 30-71234567-8 no es válido."},
        {"code": "TOTALS", "severity": "OK", "field": "totalAmount", "message": "Suman $ 1.210,50."},
        {"code": "QR", "severity": "WARN", "message": "No se encontró un código QR fiscal."}
    ]);
    sqlx::query("UPDATE arconte_documents SET validation = $2::text::jsonb WHERE id = $1")
        .bind(id)
        .bind(quoted.to_string())
        .execute(&sql().await)
        .await
        .unwrap();
    let number: String =
        sqlx::query_scalar("SELECT document_number FROM arconte_documents WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();

    // The whole reader sees everything (control).
    let whole = user_with(&grants(&ARCONTE_READ)).await;
    let full = ask(&whole, "arconte.get_doc", json!({"id": id})).await;
    let full = full.data();
    assert_eq!(full["cuit_proveedor"], "30-71234567-8");
    assert_eq!(full["lineas"].as_array().unwrap().len(), 1);
    assert_eq!(full["validacion"].as_array().unwrap().len(), 3);

    // Supplier, total and currency only.
    let part = arconte_reader_with_fields(&["supplierName", "totalAmount", "currency"]).await;
    let got = ask(&part, "arconte.get_doc", json!({"id": id})).await;
    let got = got.data();
    assert_eq!(got["proveedor"], supplier);
    assert_eq!(got["total"], "1210.50");
    for hidden in ["cuit_proveedor", "numero", "fecha", "cae", "tipo", "neto"] {
        assert!(got[hidden].is_null(), "{hidden} leaked: {got}");
    }
    assert!(got["total_lineas"].is_null(), "{got}");
    assert!(got["lineas"].as_array().unwrap().is_empty(), "{got}");
    let codes: Vec<&str> = got["validacion"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["code"].as_str().unwrap())
        .collect();
    // The CUIT check (and its message) is gone; the total check needs the other amounts too.
    assert_eq!(codes, ["QR"], "{got}");
    assert!(!got.to_string().contains("30-71234567-8"), "{got}");

    let listed = ask(&part, "arconte.list_docs", json!({"search": supplier})).await;
    let doc = &listed.data()["documentos"][0];
    assert_eq!(doc["proveedor"], supplier);
    assert!(doc["numero"].is_null() && doc["fecha"].is_null(), "{doc}");
    // A search by a field it cannot read finds nothing: it never matches on it.
    let by_number = ask(&part, "arconte.list_docs", json!({"search": number})).await;
    assert_eq!(by_number.data()["total"], 0, "{}", by_number.raw);
    let by_number = ask(&whole, "arconte.list_docs", json!({"search": number})).await;
    assert_eq!(by_number.data()["total"], 1);

    // The analysis is refused (not answered with part of the data) when it needs a hidden field.
    let by_month = ask(&part, "arconte.analyze", json!({"group_by": "month"})).await;
    assert_eq!(
        tool_event(&by_month, "TOOL_CALL_RESULT").data["status"],
        "error"
    );
    assert!(
        by_month.raw.contains("No tenés permiso"),
        "{}",
        by_month.raw
    );
    let by_supplier = ask(&part, "arconte.analyze", json!({"group_by": "supplier"})).await;
    assert!(by_supplier.result.is_some(), "{}", by_supplier.raw);

    // Amounts and the supplier ranking need their fields; prices need the lines.
    let closed = arconte_reader_with_fields(&[]).await;
    let insights = ask(&closed, "arconte.insights", json!({"days": 30})).await;
    let insights = insights.data();
    assert!(
        insights["totals"].as_array().unwrap().is_empty(),
        "{insights}"
    );
    assert!(
        insights["topSuppliers"].as_array().unwrap().is_empty(),
        "{insights}"
    );
    assert_eq!(insights["amountProcessed"], "0");
    let rest_insights = rest(&closed, "/api/v1/arconte/insights?days=30").await;
    assert!(rest_insights["totals"].as_array().unwrap().is_empty());
    assert!(rest_insights["topSuppliers"].as_array().unwrap().is_empty());
    let prices = ask(&closed, "arconte.purchase_prices", json!({"days": 30})).await;
    assert!(prices.data()["lineas"].as_array().unwrap().is_empty());
    let rest_prices = rest(&closed, "/api/v1/arconte/purchase-prices?days=30").await;
    assert!(rest_prices["lines"].as_array().unwrap().is_empty());
    forget_docs(&[id]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_voided_document_counts_in_no_month_analysis_or_visual_report() {
    let token = user_with(&grants(&[
        "app.arconte:visible",
        "arconte_documents:read",
        "tool.vantios-visual-stats:execute",
    ]))
    .await;
    let month = json!({"mes": "2010-05"});
    let before = ask(&token, "arconte.insights", month.clone()).await;
    let before = before.data().clone();

    let supplier = base("Anulada ");
    let id = arconte_doc("acme", &supplier, "ARS", "400.00", "exported").await;
    set_created_at(id, Utc.with_ymd_and_hms(2010, 5, 15, 12, 0, 0).unwrap()).await;
    add_line("acme", id, 1, &supplier, "200").await;
    sqlx::query(
        "UPDATE arconte_documents SET status = 'voided', voided_at = now(), void_reason = 'x', \
           voided_by = (SELECT id FROM users u WHERE u.tenant_id = arconte_documents.tenant_id \
                        LIMIT 1), alert_count = 1 WHERE id = $1",
    )
    .bind(id)
    .execute(&sql().await)
    .await
    .unwrap();

    let after = ask(&token, "arconte.insights", month).await;
    let after = after.data().clone();
    for key in [
        "received",
        "read",
        "approved",
        "waiting",
        "failed",
        "withAlerts",
        "byStatus",
        "totals",
        "topSuppliers",
    ] {
        assert_eq!(after[key], before[key], "{key}");
    }

    for group_by in ["supplier", "status", "item", "month"] {
        let analysis = ask(
            &token,
            "arconte.analyze",
            json!({"group_by": group_by, "supplier": supplier, "status": "all", "from": "2000-01-01"}),
        )
        .await;
        assert_eq!(analysis.data()["total_documentos"], 0, "{group_by}");
    }
    // Its own state is not a figure to ask for.
    let asked = ask(
        &token,
        "arconte.analyze",
        json!({"group_by": "supplier", "status": "voided"}),
    )
    .await;
    assert_eq!(
        tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
        "error"
    );

    let report = crate::actions::visual_query(
        &token,
        json!({"source": "arconte", "groupBy": "status", "status": "all", "supplier": supplier,
               "from": "2000-01-01"}),
    )
    .await;
    assert_eq!(report.status, 200, "{}", report.body);
    assert_eq!(report.body["breakdown"], json!([]), "{}", report.body);
    forget_docs(&[id]).await;
}
