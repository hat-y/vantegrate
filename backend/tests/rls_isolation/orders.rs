//! Order storage (T56, migration 0024, ADR-0001 D46): `order_items`, `product_stock`,
//! `stock_movements` and `order_number_counters` force RLS with the policy pair, stay inside their
//! tenant, give the app role only the documented grants (the ledger is append-only), refuse lines
//! and movements that point at records of another tenant or of another object, and enforce the
//! value CHECKs (qty > 0, price >= 0, quantity >= 0, delta <> 0, known reason).

use super::*;

pub(crate) type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

pub(crate) struct Fx {
    pub tenant: Uuid,
    pub order: Uuid,
    pub customer: Uuid,
    pub product_a: Uuid,
    pub product_b: Uuid,
    pub user: Uuid,
}

async fn object_id(tx: &mut Tx, api_name: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = $1")
        .bind(api_name)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

pub(crate) async fn record(
    tx: &mut Tx,
    tenant: Uuid,
    object: Uuid,
    user: Uuid,
    data: &str,
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
         VALUES ($1, $2, $3, $4::text::jsonb, $5, $5, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(object)
    .bind(data)
    .bind(user)
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

/// Commits an Order, a Customer and two Products (stock 10 and 0) for `slug`.
pub(crate) async fn fixture(pool: &PgPool, slug: &str) -> Fx {
    let tenant = tenant_id(pool, slug).await;
    let mut tx = tx_as(pool, tenant).await;
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let (order_o, customer_o, product_o) = (
        object_id(&mut tx, "Order").await,
        object_id(&mut tx, "Customer").await,
        object_id(&mut tx, "Product").await,
    );
    let order = record(&mut tx, tenant, order_o, user, r#"{"status":"borrador"}"#).await;
    let customer = record(&mut tx, tenant, customer_o, user, r#"{"Name":"c"}"#).await;
    let product_a = record(
        &mut tx,
        tenant,
        product_o,
        user,
        r#"{"Name":"a","stock":10}"#,
    )
    .await;
    let product_b = record(
        &mut tx,
        tenant,
        product_o,
        user,
        r#"{"Name":"b","stock":0}"#,
    )
    .await;
    tx.commit().await.unwrap();
    Fx {
        tenant,
        order,
        customer,
        product_a,
        product_b,
        user,
    }
}

/// Inserts a line the way the store does: object ids read from the records themselves.
async fn line(
    tx: &mut Tx,
    tenant: Uuid,
    order: Uuid,
    product: Uuid,
    qty: i32,
    price: i64,
    pos: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
           product_object_id, position, qty, unit_price_cents, currency) \
         SELECT $1, $2, o.id, o.object_id, p.id, p.object_id, $5, $6, $7, 'ARS' \
         FROM custom_object_records o, custom_object_records p WHERE o.id = $3 AND p.id = $4",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(order)
    .bind(product)
    .bind(pos)
    .bind(qty)
    .bind(price)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn stock_row(tx: &mut Tx, tenant: Uuid, product: Uuid, qty: i32) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
         SELECT $1, id, object_id, $3 FROM custom_object_records WHERE id = $2",
    )
    .bind(tenant)
    .bind(product)
    .bind(qty)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn movement(
    tx: &mut Tx,
    tenant: Uuid,
    product: Uuid,
    order: Option<Uuid>,
    delta: i32,
    reason: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO stock_movements (id, tenant_id, product_id, order_id, order_object_id, \
           order_api_name, delta, reason) \
         SELECT $1, $2, $3, $4, (SELECT object_id FROM custom_object_records WHERE id = $4), \
           CASE WHEN $4::uuid IS NULL THEN NULL ELSE 'Order' END, $5, $6",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(product)
    .bind(order)
    .bind(delta)
    .bind(reason)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

/// Inserts a line with explicit object ids (what a hostile caller would send).
async fn raw_line(
    tx: &mut Tx,
    tenant: Uuid,
    (order, order_object): (Uuid, Uuid),
    (product, product_object): (Uuid, Uuid),
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
           product_object_id, position, qty, unit_price_cents, currency) \
         VALUES ($1, $2, $3, $4, $5, $6, 0, 1, 1, 'ARS')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(order)
    .bind(order_object)
    .bind(product)
    .bind(product_object)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn object_of_record(tx: &mut Tx, record: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT object_id FROM custom_object_records WHERE id = $1")
        .bind(record)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

const TABLES: [&str; 4] = [
    "order_items",
    "product_stock",
    "stock_movements",
    "order_number_counters",
];

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_order_tables_force_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    for table in TABLES {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}"
        );
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            policies,
            [
                ("allow_all".to_string(), "PERMISSIVE".to_string()),
                ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
            ],
            "{table}"
        );
    }
    // (table, privileges granted at table level, columns the app role may UPDATE)
    let expected: [(&str, [bool; 3], &[&str]); 4] = [
        ("order_items", [true, true, true], &[]),
        (
            "product_stock",
            [true, true, false],
            &["quantity", "updated_at"],
        ),
        ("stock_movements", [true, true, false], &[]),
        (
            "order_number_counters",
            [true, true, false],
            &["last_value"],
        ),
    ];
    for (table, [select, insert, delete], updatable) in expected {
        for (privilege, want) in [
            ("SELECT", select),
            ("INSERT", insert),
            ("DELETE", delete),
            ("UPDATE", false), // table level: only the listed columns below
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, want, "{table} {privilege}");
        }
        let columns: Vec<String> = sqlx::query_scalar(
            "SELECT column_name FROM information_schema.columns \
             WHERE table_schema = 'public' AND table_name = $1",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        for column in columns {
            let has: bool =
                sqlx::query_scalar("SELECT has_column_privilege(current_user, $1, $2, 'UPDATE')")
                    .bind(format!("public.{table}"))
                    .bind(&column)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(
                has,
                updatable.contains(&column.as_str()),
                "{table} UPDATE({column})"
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_or_writes_another_tenants_order_rows() {
    let pool = pool(1).await;
    let (acme, globex) = (fixture(&pool, "acme").await, fixture(&pool, "globex").await);
    let mut tx = tx_as(&pool, acme.tenant).await;
    line(&mut tx, acme.tenant, acme.order, acme.product_a, 2, 500, 0)
        .await
        .unwrap();
    stock_row(&mut tx, acme.tenant, acme.product_a, 5)
        .await
        .unwrap();
    movement(
        &mut tx,
        acme.tenant,
        acme.product_a,
        Some(acme.order),
        -2,
        "confirm",
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO order_number_counters (tenant_id, year, last_value) VALUES ($1, $2, 1)",
    )
    .bind(acme.tenant)
    .bind(2000 + (Uuid::now_v7().as_u128() % 900) as i32)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Globex sees none of acme's rows and cannot touch them.
    let mut tx = tx_as(&pool, globex.tenant).await;
    for table in TABLES {
        let n: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE tenant_id = $1"
        ))
        .bind(acme.tenant)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(n, 0, "{table}");
    }
    let touched = sqlx::query("DELETE FROM order_items WHERE tenant_id = $1")
        .bind(acme.tenant)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(touched, 0);
    let touched = sqlx::query("UPDATE product_stock SET quantity = 99 WHERE tenant_id = $1")
        .bind(acme.tenant)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(touched, 0);
    drop(tx);

    // A row written for another tenant is a policy violation (42501), whatever its references.
    for what in ["counter", "stock", "movement"] {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let err = match what {
            "counter" => sqlx::query(
                "INSERT INTO order_number_counters (tenant_id, year, last_value) VALUES ($1, 2998, 1)",
            )
            .bind(globex.tenant)
            .execute(&mut *tx)
            .await
            .map(|_| ()),
            "stock" => {
                let product_object = object_of_record(&mut tx, acme.product_a).await;
                sqlx::query(
                    "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
                     VALUES ($1, $2, $3, 1)",
                )
                .bind(globex.tenant)
                .bind(globex.product_a)
                .bind(product_object)
                .execute(&mut *tx)
                .await
                .map(|_| ())
            }
            _ => movement(&mut tx, globex.tenant, globex.product_a, None, 1, "adjust").await,
        }
        .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{what}: {err}");
    }
    let mut tx = tx_as(&pool, acme.tenant).await;
    let (order_object, product_object) = (
        object_of_record(&mut tx, acme.order).await,
        object_of_record(&mut tx, acme.product_a).await,
    );
    let err = raw_line(
        &mut tx,
        globex.tenant,
        (globex.order, order_object),
        (globex.product_a, product_object),
    )
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "line: {err}");
    drop(tx);

    // Without app.tenant_id there are no rows at all.
    for table in TABLES {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} without a tenant");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn lines_stock_and_movements_only_point_at_records_of_the_right_object_and_tenant() {
    let pool = pool(1).await;
    let (acme, globex) = (fixture(&pool, "acme").await, fixture(&pool, "globex").await);
    // (what, order, product): every combination below must be a foreign key violation (23503).
    let cases = [
        ("a Customer as the order", acme.customer, acme.product_a),
        ("a Customer as the product", acme.order, acme.customer),
        ("an Order as the product", acme.order, acme.order),
        ("a Product as the order", acme.product_a, acme.product_b),
    ];
    for (what, order, product) in cases {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let err = line(&mut tx, acme.tenant, order, product, 1, 1, 0)
            .await
            .unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23503"),
            "line, {what}: {err}"
        );
    }
    // Spoofing the stored object id/api name does not help: both composite keys must agree.
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, order_api_name, \
           product_id, product_object_id, position, qty, unit_price_cents, currency) \
         SELECT $1, $2, c.id, c.object_id, 'Order', p.id, p.object_id, 0, 1, 1, 'ARS' \
         FROM custom_object_records c, custom_object_records p WHERE c.id = $3 AND p.id = $4",
    )
    .bind(Uuid::now_v7())
    .bind(acme.tenant)
    .bind(acme.customer)
    .bind(acme.product_a)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);
    // A record of another tenant cannot be referenced from this tenant (composite tenant FK).
    for (order, product) in [
        (globex.order, acme.product_a),
        (acme.order, globex.product_a),
    ] {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let (order_object, product_object) = (
            object_of_record(&mut tx, acme.order).await,
            object_of_record(&mut tx, acme.product_a).await,
        );
        let err = raw_line(
            &mut tx,
            acme.tenant,
            (order, order_object),
            (product, product_object),
        )
        .await
        .unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23503"),
            "cross-tenant line: {err}"
        );
    }
    // Stock only for Products; movements only for Orders and for stocked products.
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = stock_row(&mut tx, acme.tenant, acme.customer, 1)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "stock of a Customer: {err}"
    );
    drop(tx);
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = movement(&mut tx, acme.tenant, acme.product_a, None, 1, "adjust")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "movement without a stock row: {err}"
    );
    drop(tx);
    let mut tx = tx_as(&pool, acme.tenant).await;
    stock_row(&mut tx, acme.tenant, acme.product_a, 1)
        .await
        .unwrap();
    let err = movement(
        &mut tx,
        acme.tenant,
        acme.product_a,
        Some(acme.customer),
        1,
        "adjust",
    )
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "movement for a Customer: {err}"
    );
    drop(tx);
    // The positive control: the same statements succeed with the right records.
    let mut tx = tx_as(&pool, acme.tenant).await;
    line(&mut tx, acme.tenant, acme.order, acme.product_a, 1, 1, 0)
        .await
        .unwrap();
    stock_row(&mut tx, acme.tenant, acme.product_b, 1)
        .await
        .unwrap();
    movement(
        &mut tx,
        acme.tenant,
        acme.product_b,
        Some(acme.order),
        1,
        "adjust",
    )
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn value_checks_refuse_bad_quantities_prices_deltas_and_reasons() {
    let pool = pool(1).await;
    let fx = fixture(&pool, "acme").await;
    for (what, qty, price) in [
        ("qty 0", 0, 1_i64),
        ("negative qty", -1, 1),
        ("negative price", 1, -1),
    ] {
        let mut tx = tx_as(&pool, fx.tenant).await;
        let err = line(&mut tx, fx.tenant, fx.order, fx.product_a, qty, price, 0)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
    let mut tx = tx_as(&pool, fx.tenant).await;
    line(&mut tx, fx.tenant, fx.order, fx.product_a, 1, 0, 0)
        .await
        .expect("a free product (price 0) is valid");
    let err = line(&mut tx, fx.tenant, fx.order, fx.product_a, 1, 0, 0).await;
    assert_eq!(
        sqlstate(&err.unwrap_err()).as_deref(),
        Some("23505"),
        "position unique per order"
    );
    drop(tx);
    let mut tx = tx_as(&pool, fx.tenant).await;
    let err = line(&mut tx, fx.tenant, fx.order, fx.product_a, 1, 1, -1)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23514"),
        "negative position: {err}"
    );
    drop(tx);

    let mut tx = tx_as(&pool, fx.tenant).await;
    let err = stock_row(&mut tx, fx.tenant, fx.product_a, -1)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23514"),
        "negative stock: {err}"
    );
    drop(tx);
    let mut tx = tx_as(&pool, fx.tenant).await;
    stock_row(&mut tx, fx.tenant, fx.product_a, 0)
        .await
        .expect("zero stock is valid");
    let err = sqlx::query("UPDATE product_stock SET quantity = -1 WHERE product_id = $1")
        .bind(fx.product_a)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23514"),
        "update below zero: {err}"
    );
    drop(tx);

    let mut tx = tx_as(&pool, fx.tenant).await;
    stock_row(&mut tx, fx.tenant, fx.product_b, 3)
        .await
        .unwrap();
    movement(&mut tx, fx.tenant, fx.product_b, None, -1, "adjust")
        .await
        .unwrap();
    for reason in ["confirm", "cancel", "rollback", "adjust", "seed"] {
        movement(&mut tx, fx.tenant, fx.product_b, None, 1, reason)
            .await
            .unwrap_or_else(|e| panic!("reason {reason}: {e}"));
    }
    drop(tx);
    for (what, delta, reason) in [
        ("delta 0", 0, "adjust"),
        ("unknown reason", 1, "sale"),
        ("empty reason", 1, ""),
    ] {
        let mut tx = tx_as(&pool, fx.tenant).await;
        stock_row(&mut tx, fx.tenant, fx.product_b, 3)
            .await
            .unwrap();
        let err = movement(&mut tx, fx.tenant, fx.product_b, None, delta, reason)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
    for (what, year, last) in [("year 0", 0, 1_i64), ("counter 0", 2997, 0)] {
        let mut tx = tx_as(&pool, fx.tenant).await;
        let err = sqlx::query(
            "INSERT INTO order_number_counters (tenant_id, year, last_value) VALUES ($1, $2, $3)",
        )
        .bind(fx.tenant)
        .bind(year)
        .bind(last)
        .execute(&mut *tx)
        .await
        .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_ledger_is_append_only_and_lines_can_only_be_deleted() {
    let pool = pool(1).await;
    let fx = fixture(&pool, "acme").await;
    let mut tx = tx_as(&pool, fx.tenant).await;
    stock_row(&mut tx, fx.tenant, fx.product_a, 5)
        .await
        .unwrap();
    movement(
        &mut tx,
        fx.tenant,
        fx.product_a,
        Some(fx.order),
        -1,
        "confirm",
    )
    .await
    .unwrap();
    line(&mut tx, fx.tenant, fx.order, fx.product_a, 1, 7, 0)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    for sql in [
        "UPDATE stock_movements SET delta = 9",
        "UPDATE stock_movements SET reason = 'adjust'",
        "DELETE FROM stock_movements",
        "UPDATE order_items SET qty = 9",
        "UPDATE order_items SET unit_price_cents = 0",
        "DELETE FROM product_stock",
        "DELETE FROM order_number_counters",
    ] {
        let mut tx = tx_as(&pool, fx.tenant).await;
        let err = sqlx::query(sql).execute(&mut *tx).await.unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
    let mut tx = tx_as(&pool, fx.tenant).await;
    let n = sqlx::query("DELETE FROM order_items WHERE order_id = $1")
        .bind(fx.order)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 1, "a draft line can be removed");
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM stock_movements WHERE order_id = $1")
        .bind(fx.order)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(kept, 1);
    let _ = fx.user;
}
