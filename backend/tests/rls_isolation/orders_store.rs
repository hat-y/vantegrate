//! The order store functions (T56, `vantegrate-core-store::orders`) against real Postgres: order
//! numbers, lines, stock seeding, ordered row locks and guarded stock deltas with their ledger.

use super::orders::{Fx, fixture};
use super::vantios_grants::enter_tenant;
use super::*;
use sqlx::postgres::PgPoolOptions;
use std::collections::BTreeSet;
use std::time::Duration;
use vantegrate_core_store::orders::{StockChange, StockError, StockReason};
use vantegrate_core_store::{StoreError, TenantContext};

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 8).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let globex = store
        .find_active_tenant("globex")
        .await
        .unwrap()
        .expect("globex");
    (store, acme, globex)
}

/// A year no other test or earlier run uses: counters are per (tenant, year) and persistent.
fn fresh_year() -> i32 {
    3000 + (Uuid::now_v7().as_u128() % 6000) as i32
}

async fn setup() -> (Store, TenantContext, TenantContext, Fx) {
    let (store, acme, globex) = stores().await;
    let raw = pool(1).await;
    let fx = fixture(&raw, "acme").await;
    (store, acme, globex, fx)
}

fn change(product: Uuid, delta: i32, reason: StockReason, order: Option<Uuid>) -> StockChange {
    StockChange {
        product_id: product,
        delta,
        reason,
        order_id: order,
        actor_id: None,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn order_numbers_are_sequential_per_tenant_and_year_and_independent() {
    let (store, acme, globex) = stores().await;
    let (y1, y2) = (fresh_year(), fresh_year() + 1);
    let next = |t: TenantContext, y: i32| {
        let store = store.clone();
        async move {
            let mut tx = store.begin_tenant(&t).await.unwrap();
            let n = tx.next_order_number(y).await.unwrap();
            tx.commit().await.unwrap();
            n.to_string()
        }
    };
    assert_eq!(next(acme.clone(), y1).await, format!("ORD-{y1}-001"));
    assert_eq!(next(acme.clone(), y1).await, format!("ORD-{y1}-002"));
    assert_eq!(
        next(globex.clone(), y1).await,
        format!("ORD-{y1}-001"),
        "another tenant starts at 1"
    );
    assert_eq!(
        next(acme.clone(), y2).await,
        format!("ORD-{y2}-001"),
        "another year starts at 1"
    );
    assert_eq!(next(acme.clone(), y1).await, format!("ORD-{y1}-003"));
    // Beyond three digits the number simply grows (no truncation, no wrap).
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for _ in 0..997 {
        tx.next_order_number(y2).await.unwrap();
    }
    assert_eq!(
        tx.next_order_number(y2).await.unwrap().to_string(),
        format!("ORD-{y2}-999")
    );
    assert_eq!(
        tx.next_order_number(y2).await.unwrap().to_string(),
        format!("ORD-{y2}-1000")
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_rolled_back_order_releases_its_number() {
    let (store, acme, _) = stores().await;
    let y = fresh_year();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.next_order_number(y).await.unwrap().to_string(),
        format!("ORD-{y}-001")
    );
    drop(tx); // rollback
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.next_order_number(y).await.unwrap().to_string(),
        format!("ORD-{y}-001"),
        "gap-free: the rolled-back number is reused"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn concurrent_number_allocation_never_duplicates() {
    let (store, acme, _) = stores().await;
    let y = fresh_year();
    let tasks: Vec<_> = (0..8)
        .map(|_| {
            let (store, acme) = (store.clone(), acme.clone());
            tokio::spawn(async move {
                let mut got = Vec::new();
                for _ in 0..5 {
                    let mut tx = store.begin_tenant(&acme).await.unwrap();
                    got.push(tx.next_order_number(y).await.unwrap().to_string());
                    tx.commit().await.unwrap();
                }
                got
            })
        })
        .collect();
    let mut all = Vec::new();
    for t in tasks {
        all.extend(t.await.unwrap());
    }
    let distinct: BTreeSet<_> = all.iter().cloned().collect();
    assert_eq!(all.len(), 40);
    assert_eq!(distinct.len(), 40, "no duplicate numbers: {all:?}");
    let want: BTreeSet<_> = (1..=40).map(|n| format!("ORD-{y}-{n:03}")).collect();
    assert_eq!(distinct, want, "exactly 1..=40, no gaps");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn lines_are_added_listed_in_order_snapshotted_and_removed() {
    let (store, acme, globex, fx) = setup().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let a = tx
        .insert_order_line(fx.order, fx.product_a, 2, 1999)
        .await
        .unwrap()
        .expect("line");
    let b = tx
        .insert_order_line(fx.order, fx.product_b, 1, 0)
        .await
        .unwrap()
        .expect("line");
    assert_eq!((a.position, b.position), (0, 1));
    assert_eq!(a.id.get_version_num(), 7);
    assert_eq!(
        (a.qty, a.unit_price_cents, a.product_id),
        (2, 1999, fx.product_a)
    );
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let lines = tx.list_order_lines(fx.order).await.unwrap();
    assert_eq!(lines, [a.clone(), b.clone()]);
    // Bad input leaves the lines untouched: records of another object are not orders/products.
    assert!(
        tx.insert_order_line(fx.order, fx.order, 1, 1)
            .await
            .unwrap_err()
            .is_foreign_key_violation()
    );
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    // An unknown record is "not found", not an error.
    assert!(
        tx.insert_order_line(Uuid::now_v7(), fx.product_a, 1, 1)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        tx.insert_order_line(fx.order, Uuid::now_v7(), 1, 1)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(tx.list_order_lines(fx.order).await.unwrap().len(), 2);
    tx.commit().await.unwrap();

    // Another tenant sees no lines and cannot delete them.
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(other.list_order_lines(fx.order).await.unwrap().is_empty());
    assert!(!other.delete_order_line(fx.order, a.id).await.unwrap());
    other.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(
        !tx.delete_order_line(fx.product_a, a.id).await.unwrap(),
        "wrong order id"
    );
    assert!(tx.delete_order_line(fx.order, a.id).await.unwrap());
    assert!(
        !tx.delete_order_line(fx.order, a.id).await.unwrap(),
        "already gone"
    );
    assert_eq!(tx.list_order_lines(fx.order).await.unwrap(), [b]);
    // The next line takes a fresh position after the remaining one.
    let c = tx
        .insert_order_line(fx.order, fx.product_a, 1, 5)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(c.position, 2);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn stock_is_seeded_once_from_the_product_record_with_a_seed_movement() {
    let (store, acme, globex, fx) = setup().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (stock, seeded) = tx
        .ensure_product_stock(fx.product_a)
        .await
        .unwrap()
        .expect("product");
    assert_eq!(
        (stock.quantity, seeded),
        (10, true),
        "seeded from the record's stock field"
    );
    tx.commit().await.unwrap();

    // The record's stock field changes afterwards: the existing row wins, nothing is re-seeded.
    let raw = pool(1).await;
    let mut t = tx_as(&raw, fx.tenant).await;
    sqlx::query("UPDATE custom_object_records SET data = '{\"stock\":77}'::jsonb WHERE id = $1")
        .bind(fx.product_a)
        .execute(&mut *t)
        .await
        .unwrap();
    t.commit().await.unwrap();
    drop(raw);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (stock, seeded) = tx
        .ensure_product_stock(fx.product_a)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((stock.quantity, seeded), (10, false));
    let moves = tx.list_product_stock_movements(fx.product_a).await.unwrap();
    assert_eq!(moves.len(), 1, "one seed movement only");
    assert_eq!(
        (moves[0].delta, moves[0].reason.as_str(), moves[0].order_id),
        (10, "seed", None)
    );
    // Zero stock seeds a row without a movement (a ledger delta cannot be 0).
    let (zero, seeded) = tx
        .ensure_product_stock(fx.product_b)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((zero.quantity, seeded), (0, true));
    assert!(
        tx.list_product_stock_movements(fx.product_b)
            .await
            .unwrap()
            .is_empty()
    );
    // An unknown record and a record of another tenant have no stock.
    assert!(
        tx.ensure_product_stock(Uuid::now_v7())
            .await
            .unwrap()
            .is_none()
    );
    tx.commit().await.unwrap();
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .ensure_product_stock(fx.product_a)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn concurrent_first_use_seeds_the_stock_exactly_once() {
    let (store, acme, _, fx) = setup().await;
    let tasks: Vec<_> = (0..6)
        .map(|_| {
            let (store, acme, p) = (store.clone(), acme.clone(), fx.product_a);
            tokio::spawn(async move {
                let mut tx = store.begin_tenant(&acme).await.unwrap();
                let (_, seeded) = tx.ensure_product_stock(p).await.unwrap().unwrap();
                tx.commit().await.unwrap();
                seeded
            })
        })
        .collect();
    let mut seeded = 0;
    for t in tasks {
        seeded += usize::from(t.await.unwrap());
    }
    assert_eq!(seeded, 1);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.list_product_stock_movements(fx.product_a)
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_delta_moves_stock_and_writes_the_ledger_but_never_below_zero() {
    let (store, acme, _, fx) = setup().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.ensure_product_stock(fx.product_a)
        .await
        .unwrap()
        .unwrap();
    let mut c = change(fx.product_a, -4, StockReason::Confirm, Some(fx.order));
    c.actor_id = Some(fx.user);
    assert_eq!(tx.apply_stock_delta(&c).await.unwrap().quantity, 6);
    assert_eq!(
        tx.apply_stock_delta(&change(
            fx.product_a,
            4,
            StockReason::Cancel,
            Some(fx.order)
        ))
        .await
        .unwrap()
        .quantity,
        10
    );
    assert_eq!(
        tx.apply_stock_delta(&change(fx.product_a, -10, StockReason::Adjust, None))
            .await
            .unwrap()
            .quantity,
        0,
        "exactly zero is allowed"
    );
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let before = tx.list_product_stock_movements(fx.product_a).await.unwrap();
    assert_eq!(
        before
            .iter()
            .map(|m| (m.delta, m.reason.as_str()))
            .collect::<Vec<_>>(),
        [
            (10, "seed"),
            (-4, "confirm"),
            (4, "cancel"),
            (-10, "adjust")
        ]
    );
    assert_eq!(
        (before[1].order_id, before[1].actor_id),
        (Some(fx.order), Some(fx.user))
    );
    assert_eq!(before[3].order_id, None);

    // Below zero: typed error, quantity and ledger unchanged, the transaction still usable.
    let err = tx
        .apply_stock_delta(&change(
            fx.product_a,
            -1,
            StockReason::Confirm,
            Some(fx.order),
        ))
        .await
        .unwrap_err();
    assert!(
        matches!(err, StockError::Insufficient { product_id, available: 0, requested: 1 } if product_id == fx.product_a),
        "{err:?}"
    );
    assert_eq!(
        tx.list_product_stock_movements(fx.product_a).await.unwrap(),
        before
    );
    assert_eq!(
        tx.lock_product_stock(&[fx.product_a]).await.unwrap()[0].quantity,
        0
    );
    tx.commit().await.unwrap();

    // A product with no stock row yet, a zero delta and an overflow are refused cleanly too.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let err = tx
        .apply_stock_delta(&change(fx.product_b, 1, StockReason::Adjust, None))
        .await
        .unwrap_err();
    assert!(
        matches!(err, StockError::NoStockRow(p) if p == fx.product_b),
        "{err:?}"
    );
    let err = tx
        .apply_stock_delta(&change(fx.product_a, 0, StockReason::Adjust, None))
        .await
        .unwrap_err();
    assert!(matches!(err, StockError::ZeroDelta), "{err:?}");
    tx.apply_stock_delta(&change(fx.product_a, i32::MAX, StockReason::Adjust, None))
        .await
        .unwrap();
    let err = tx
        .apply_stock_delta(&change(fx.product_a, 1, StockReason::Adjust, None))
        .await
        .unwrap_err();
    assert!(
        matches!(err, StockError::Overflow(p) if p == fx.product_a),
        "{err:?}"
    );
    assert_eq!(
        tx.list_product_stock_movements(fx.product_a)
            .await
            .unwrap()
            .len(),
        5
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_failed_delta_in_a_multi_product_change_can_be_rolled_back_whole() {
    let (store, acme, _, fx) = setup().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.ensure_product_stock(fx.product_a)
        .await
        .unwrap()
        .unwrap();
    tx.ensure_product_stock(fx.product_b)
        .await
        .unwrap()
        .unwrap();
    tx.commit().await.unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.apply_stock_delta(&change(
        fx.product_a,
        -3,
        StockReason::Confirm,
        Some(fx.order),
    ))
    .await
    .unwrap();
    let err = tx
        .apply_stock_delta(&change(
            fx.product_b,
            -1,
            StockReason::Confirm,
            Some(fx.order),
        ))
        .await
        .unwrap_err();
    assert!(matches!(err, StockError::Insufficient { .. }), "{err:?}");
    drop(tx); // the caller rolls back: the first decrement must not survive
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let a = tx.lock_product_stock(&[fx.product_a]).await.unwrap();
    assert_eq!(a[0].quantity, 10);
    assert_eq!(
        tx.list_order_stock_movements(fx.order).await.unwrap().len(),
        0
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn locks_are_taken_in_product_id_order_so_opposite_requests_do_not_deadlock() {
    let (store, acme, _, fx) = setup().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.ensure_product_stock(fx.product_a)
        .await
        .unwrap()
        .unwrap();
    tx.ensure_product_stock(fx.product_b)
        .await
        .unwrap()
        .unwrap();
    tx.commit().await.unwrap();
    let (lo, hi) = if fx.product_a < fx.product_b {
        (fx.product_a, fx.product_b)
    } else {
        (fx.product_b, fx.product_a)
    };
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let ids: Vec<Uuid> = tx
        .lock_product_stock(&[hi, lo, hi])
        .await
        .unwrap()
        .iter()
        .map(|s| s.product_id)
        .collect();
    assert_eq!(ids, [lo, hi], "sorted and de-duplicated");
    tx.commit().await.unwrap();

    for round in 0..20 {
        let mk = |first: Uuid, second: Uuid| {
            let (store, acme) = (store.clone(), acme.clone());
            tokio::spawn(async move {
                let mut tx = store.begin_tenant(&acme).await.unwrap();
                tx.lock_product_stock(&[first, second]).await.unwrap();
                tokio::time::sleep(Duration::from_millis(30)).await; // widen the overlap window
                tx.commit().await.unwrap();
            })
        };
        let (t1, t2) = (mk(lo, hi), mk(hi, lo));
        let both =
            tokio::time::timeout(Duration::from_secs(20), async { (t1.await, t2.await) }).await;
        let (r1, r2) = both.unwrap_or_else(|_| panic!("round {round}: deadlock or stall"));
        r1.unwrap_or_else(|e| panic!("round {round}: {e}"));
        r2.unwrap_or_else(|e| panic!("round {round}: {e}"));
    }
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0086_order_line_currency.sql")
        .split("-- @backfill\n")
        .nth(1)
        .and_then(|rest| rest.split("\nALTER TABLE order_items ALTER").next())
        .expect("marker in migration 0086")
}

/// Sets `data.currency` of a record of the fixture.
async fn set_currency(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, id: Uuid, code: &str) {
    sqlx::query(
        "UPDATE custom_object_records SET data = jsonb_set(data, '{currency}', to_jsonb($2::text)) \
         WHERE id = $1",
    )
    .bind(id)
    .bind(code)
    .execute(&mut **tx)
    .await
    .unwrap();
}

/// Two writers of one order cannot put two currencies in it (lesson 14): the second one waits
/// for the order and then reads the first line. Everything is removed at the end.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn two_simultaneous_first_lines_of_different_currencies_do_not_both_enter() {
    let (store, acme, _, fx) = setup().await;
    let raw = pool(1).await;
    let mut tx = raw.begin().await.unwrap();
    enter_tenant(&mut tx, acme.id()).await;
    set_currency(&mut tx, fx.product_b, "USD").await;
    tx.commit().await.unwrap();

    let mut first = store.begin_tenant(&acme).await.unwrap();
    let line = first
        .insert_order_line(fx.order, fx.product_a, 1, 100)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        line.currency, "ARS",
        "a product without one: the tenant default"
    );
    let second = tokio::spawn({
        let (store, acme, order, product) = (store.clone(), acme.clone(), fx.order, fx.product_b);
        async move {
            let mut tx = store.begin_tenant(&acme).await.unwrap();
            tx.insert_order_line(order, product, 1, 100).await
        }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!second.is_finished(), "it waits for the first writer");
    first.commit().await.unwrap();
    let refused = second.await.unwrap().unwrap_err();
    assert!(
        matches!(&refused, StoreError::OrderCurrencyMismatch { order, line }
            if order.as_slice() == ["ARS"] && line == "USD"),
        "{refused}"
    );
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(tx.list_order_lines(fx.order).await.unwrap().len(), 1);
    tx.delete_order_line(fx.order, line.id).await.unwrap();
    // With no lines left the order is free again.
    let line = tx
        .insert_order_line(fx.order, fx.product_b, 1, 100)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(line.currency, "USD");
    drop(tx);
}

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

/// A record of the builtin `object`, deleted or not.
async fn record(tx: &mut Tx, tenant: Uuid, object: &str, data: &str, deleted: bool) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, deleted_at) \
         SELECT $1, $2, id, $3::jsonb, CASE WHEN $5 THEN now() END \
         FROM object_definitions WHERE tenant_id = $2 AND api_name = $4",
    )
    .bind(id)
    .bind(tenant)
    .bind(data)
    .bind(object)
    .bind(deleted)
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

/// A line without a currency, created `days_ago`, the way it was stored before 0086.
async fn old_line(tx: &mut Tx, order: Uuid, product: Uuid, days_ago: i32) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
           product_object_id, position, qty, unit_price_cents, created_at) \
         SELECT $1, o.tenant_id, o.id, o.object_id, p.id, p.object_id, 0, 2, 999, \
           now() - make_interval(days => $4) \
         FROM custom_object_records o, custom_object_records p WHERE o.id = $2 AND p.id = $3",
    )
    .bind(id)
    .bind(order)
    .bind(product)
    .bind(days_ago)
    .execute(&mut **tx)
    .await
    .unwrap();
    // The insert trigger fills it: take it back out, as the old schema had none.
    sqlx::query("UPDATE order_items SET currency = NULL WHERE id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await
        .unwrap();
    id
}

/// The audit row of a record update `days_ago`, as the records API writes it.
async fn changed(tx: &mut Tx, tenant: Uuid, record: Uuid, days_ago: i32, old: &str, new: &str) {
    sqlx::query(
        "INSERT INTO custom_object_record_audit (id, tenant_id, record_id, object_id, \
           target_type, operation, old_value, new_value, object_version, created_at) \
         SELECT $1, $2, id, object_id, 'record', 'update', $4::jsonb, $5::jsonb, 1, \
           now() - make_interval(days => $3) FROM custom_object_records WHERE id = $6",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(days_ago)
    .bind(old)
    .bind(new)
    .bind(record)
    .execute(&mut **tx)
    .await
    .unwrap();
}

/// The two tests that change the tenant default and write lines take turns: one of them alters
/// the table, so in parallel they could lock each other.
async fn one_at_a_time(tx: &mut Tx) {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('test:order-line-currency', 0))")
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn set_default(tx: &mut Tx, tenant: Uuid, currency: &str) {
    sqlx::query(
        "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
         ON CONFLICT (tenant_id) DO UPDATE SET default_currency = $2",
    )
    .bind(tenant)
    .bind(currency)
    .execute(&mut **tx)
    .await
    .unwrap();
}

const ARS: &str = r#"{"currency":"ARS"}"#;
const USD: &str = r#"{"currency":"USD"}"#;
const NONE: &str = "{}";

/// Migration 0086 on lines that have no currency yet, as their owner; everything rolls back. The
/// currency is the one the product had when the line was created, rebuilt from the record audit.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0086_rebuilds_the_currency_each_product_had_when_it_was_sold() {
    let raw = pool(1).await;
    let acme = tenant_id(&raw, "acme").await;
    let globex = tenant_id(&raw, "globex").await;
    let owner = PgPoolOptions::new()
        .max_connections(1)
        .connect(&migrator_url())
        .await
        .unwrap();
    let mut tx = owner.begin().await.unwrap();
    one_at_a_time(&mut tx).await;
    sqlx::query("ALTER TABLE order_items ALTER COLUMN currency DROP NOT NULL")
        .execute(&mut *tx)
        .await
        .unwrap();

    let mut lines: Vec<(&str, Uuid, Uuid, &str)> = Vec::new();
    enter_tenant(&mut tx, acme).await;
    set_default(&mut tx, acme, "ARS").await;
    // The tenant's default was USD until 5 days ago.
    sqlx::query(
        "INSERT INTO setup_audit_trail (id, tenant_id, action, section, target_type, target_key, \
           before, after, created_at) \
         VALUES ($1, $2, 'update', 'settings', 'setting', 'default_currency', $3::jsonb, \
           $4::jsonb, now() - interval '5 days')",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(USD)
    .bind(ARS)
    .execute(&mut *tx)
    .await
    .unwrap();

    // `(case, product today, deleted, order data, line days ago, changes, want)`.
    type Case<'a> = (
        &'a str,
        &'a str,
        bool,
        &'a str,
        i32,
        &'a [(i32, &'a str, &'a str)],
        &'a str,
    );
    let cases: [Case; 9] = [
        (
            "changed after",
            USD,
            false,
            NONE,
            10,
            &[(8, ARS, USD)],
            "ARS",
        ),
        (
            "changed twice, a price edit first",
            r#"{"currency":"EUR"}"#,
            false,
            NONE,
            10,
            &[
                (9, ARS, ARS),
                (8, ARS, USD),
                (7, USD, r#"{"currency":"EUR"}"#),
            ],
            "ARS",
        ),
        (
            "changed before",
            USD,
            false,
            NONE,
            10,
            &[(12, ARS, USD)],
            "USD",
        ),
        (
            "never changed",
            " {\"currency\":\" usd \"}",
            false,
            NONE,
            10,
            &[],
            "USD",
        ),
        (
            "deleted and changed",
            USD,
            true,
            NONE,
            10,
            &[(8, ARS, USD)],
            "ARS",
        ),
        (
            "none at sale, added later",
            ARS,
            false,
            NONE,
            10,
            &[(8, NONE, ARS)],
            "USD",
        ),
        (
            "none, sold after the default changed",
            NONE,
            false,
            NONE,
            2,
            &[],
            "ARS",
        ),
        ("none, the order says", NONE, false, USD, 2, &[], "USD"),
        (
            "not a code",
            r#"{"currency":"pesos"}"#,
            false,
            USD,
            10,
            &[],
            "USD",
        ),
    ];
    for (name, product, deleted, order, days, changes, want) in cases {
        let product = record(&mut tx, acme, "Product", product, deleted).await;
        let order = record(&mut tx, acme, "Order", order, false).await;
        let line = old_line(&mut tx, order, product, days).await;
        for (ago, old, new) in changes {
            changed(&mut tx, acme, product, *ago, old, new).await;
        }
        lines.push((name, acme, line, want));
    }
    // Another tenant: its own history and default, never the first one's.
    enter_tenant(&mut tx, globex).await;
    set_default(&mut tx, globex, "USD").await;
    for (name, product, changes, want) in [
        ("globex changed after", ARS, &[(1, USD, ARS)][..], "USD"),
        ("globex none", NONE, &[][..], "USD"),
    ] {
        let product = record(&mut tx, globex, "Product", product, false).await;
        let order = record(&mut tx, globex, "Order", NONE, false).await;
        let line = old_line(&mut tx, order, product, 3).await;
        for (ago, old, new) in changes {
            changed(&mut tx, globex, product, *ago, old, new).await;
        }
        lines.push((name, globex, line, want));
    }

    for (round, report) in [
        "history=4 product=2 order=2 default_at_sale=1 default_today=2",
        "history=0 product=0 order=0 default_at_sale=0 default_today=0",
    ]
    .iter()
    .enumerate()
    {
        sqlx::raw_sql(backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        let said: String = sqlx::query_scalar("SELECT current_setting('vantegrate.backfill_0086')")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(said, *report, "round {round}");
        for (name, tenant, line, want) in &lines {
            enter_tenant(&mut tx, *tenant).await;
            let got: (String, i32, i64) = sqlx::query_as(
                "SELECT currency, qty, unit_price_cents FROM order_items WHERE id = $1",
            )
            .bind(line)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert_eq!(
                got,
                (want.to_string(), 2, 999),
                "{name}, round {round}: amounts untouched"
            );
        }
    }
}

/// The API of before 0086 inserts lines without a currency (a rollback of a deploy): the
/// database fills it by the same rule.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_line_inserted_without_a_currency_gets_the_products_or_the_tenants_default() {
    let raw = pool(1).await;
    let acme = tenant_id(&raw, "acme").await;
    let mut tx = raw.begin().await.unwrap();
    one_at_a_time(&mut tx).await;
    enter_tenant(&mut tx, acme).await;
    set_default(&mut tx, acme, "ARS").await;
    for (data, want) in [
        (r#"{"currency":" usd "}"#, "USD"),
        (NONE, "ARS"),
        (r#"{"currency":"pesos"}"#, "ARS"),
    ] {
        let product = record(&mut tx, acme, "Product", data, false).await;
        let order = record(&mut tx, acme, "Order", NONE, false).await;
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
               product_object_id, position, qty, unit_price_cents) \
             SELECT $1, o.tenant_id, o.id, o.object_id, p.id, p.object_id, 0, 1, 1 \
             FROM custom_object_records o, custom_object_records p \
             WHERE o.id = $2 AND p.id = $3",
        )
        .bind(id)
        .bind(order)
        .bind(product)
        .execute(&mut *tx)
        .await
        .unwrap();
        let got: String = sqlx::query_scalar("SELECT currency FROM order_items WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(got, want, "{data}");
    }
}
