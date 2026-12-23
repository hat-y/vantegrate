//! sellium-records S12-S13: a customer's twins are a notice, a product's SKU is one among the live
//! products, and a customer's e-mail looks like one.

use super::*;

const CUSTOMERS: &str = "/api/v1/objects/Customer/records";
const PRODUCTS: &str = "/api/v1/objects/Product/records";

async fn post(host: &str, t: &str, path: &str, data: Value) -> Res {
    call(
        Method::POST,
        host,
        path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

async fn change(host: &str, t: &str, path: &str, id: &str, data: Value) -> Res {
    let path = format!("{path}/{id}");
    call(
        Method::PATCH,
        host,
        &path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

async fn made(host: &str, t: &str, path: &str, data: Value) -> String {
    let res = post(host, t, path, data).await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

async fn action(host: &str, t: &str, path: &str, id: &str, what: &str) -> Res {
    let path = format!("{path}/{id}/{what}");
    call(Method::POST, host, &path, Some(t), Some(json!({}))).await
}

async fn twins(host: &str, t: &str, id: &str) -> Res {
    let path = format!("/api/v1/sellium/customers/{id}/twins");
    call(Method::GET, host, &path, Some(t), None).await
}

/// `(id, matches)` of the twins of `id`.
async fn twins_of(host: &str, t: &str, id: &str) -> Vec<(String, Vec<String>)> {
    let res = twins(host, t, id).await;
    res.assert_status(200);
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let matches = i["matches"].as_array().unwrap();
            (
                i["id"].as_str().unwrap().to_string(),
                matches.iter().map(|m| m.as_str().unwrap().into()).collect(),
            )
        })
        .collect()
}

fn digits() -> String {
    format!("{:09}", Uuid::now_v7().as_u128() % 1_000_000_000)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_twin_is_found_by_email_phone_or_identification_and_never_refused() {
    let host = host("acme");
    let t = admin(&host).await;
    let (mail, number) = (format!("{}@twin.test", base("tw")), digits());
    let first = made(
        &host,
        &t,
        CUSTOMERS,
        json!({ "Name": "Lucía", "email": mail, "phone": format!("+54 341 {number}"),
            "identificacion": format!("20-{number}-K") }),
    )
    .await;
    assert!(twins_of(&host, &t, &first).await.is_empty());
    for (data, by) in [
        (
            json!({ "email": format!("  {} ", mail.to_uppercase()) }),
            "email",
        ),
        (json!({ "phone": format!("(54341) {number}") }), "phone"),
        (
            json!({ "identificacion": format!("20{number}k") }),
            "identificacion",
        ),
    ] {
        let mut data = data;
        data["Name"] = json!("Otra");
        let other = made(&host, &t, CUSTOMERS, data).await;
        let found = twins_of(&host, &t, &other).await;
        assert!(
            found.contains(&(first.clone(), vec![by.to_string()])),
            "{by}: {found:?}"
        );
        let back = twins_of(&host, &t, &first).await;
        assert!(back.iter().any(|(id, _)| *id == other), "{by}: {back:?}");
        action(&host, &t, CUSTOMERS, &other, "delete")
            .await
            .assert_status(204);
        let after = twins_of(&host, &t, &first).await;
        assert!(after.iter().all(|(id, _)| *id != other), "{by}: {after:?}");
    }
    // Editing into someone else's number is not refused either; blanks never match.
    let blank = made(
        &host,
        &t,
        CUSTOMERS,
        json!({ "Name": "B", "phone": "-", "email": "" }),
    )
    .await;
    let blank2 = made(
        &host,
        &t,
        CUSTOMERS,
        json!({ "Name": "C", "phone": "-", "email": "" }),
    )
    .await;
    assert!(twins_of(&host, &t, &blank).await.is_empty());
    assert!(twins_of(&host, &t, &blank2).await.is_empty());
    change(&host, &t, CUSTOMERS, &blank, json!({ "email": mail }))
        .await
        .assert_status(200);
    assert_eq!(twins_of(&host, &t, &blank).await[0].0, first);
    // What they share is said with the value the other one stores.
    let found = twins(&host, &t, &blank).await;
    assert_eq!(found.body["items"][0]["values"], json!([mail]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_twin_the_person_may_not_read_is_neither_named_nor_counted() {
    let host = host("acme");
    let t = admin(&host).await;
    let mail = format!("{}@twin.test", base("tw"));
    let hidden = made(
        &host,
        &t,
        CUSTOMERS,
        json!({ "Name": "Hidden", "email": mail }),
    )
    .await;
    let user = new_user(&host, &t).await;
    grant_on(&host, &t, &user, "customers", &["read", "create"]).await;
    let own = made(
        &host,
        &user,
        CUSTOMERS,
        json!({ "Name": "Own", "email": mail }),
    )
    .await;
    let res = twins(&host, &user, &own).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "items": [] }));
    twins(&host, &user, &hidden)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // Without the field, its value tells nothing.
    let narrow = new_user(&host, &t).await;
    let grants = [
        "customers:read",
        "customers:view_all",
        "customers.phone:read",
    ];
    grant(&host, &t, &narrow, &grants.map(String::from)).await;
    assert!(twins_of(&host, &narrow, &own).await.is_empty());
    assert!(!twins_of(&host, &t, &own).await.is_empty());
    let none = new_user(&host, &t).await;
    twins(&host, &none, &own)
        .await
        .assert_problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_customer_email_must_look_like_one() {
    let host = host("acme");
    let t = admin(&host).await;
    let id = made(
        &host,
        &t,
        CUSTOMERS,
        json!({ "Name": "E", "email": "a@b.test" }),
    )
    .await;
    for bad in [
        "abc",
        "a@b",
        "@b.test",
        "a@.test",
        "a b@c.test",
        "a@b@c.test",
        "a@b.",
    ] {
        for res in [
            post(&host, &t, CUSTOMERS, json!({ "Name": "E", "email": bad })).await,
            change(&host, &t, CUSTOMERS, &id, json!({ "email": bad })).await,
        ] {
            res.assert_problem(400, "INVALID_EMAIL");
            assert_eq!(res.pointers(), ["/data/email"], "{bad}");
        }
    }
    for good in [" A.b+1@Sub.example.test ", ""] {
        change(&host, &t, CUSTOMERS, &id, json!({ "email": good }))
            .await
            .assert_status(200);
    }
    // One already stored stays editable until the e-mail itself is written.
    sqlx::query(
        "UPDATE custom_object_records SET data = data || '{\"email\":\"viejo\"}' WHERE id = $1",
    )
    .bind(id.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    change(
        &host,
        &t,
        CUSTOMERS,
        &id,
        json!({ "email": "viejo", "phone": "1" }),
    )
    .await
    .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_live_product_keeps_its_sku_from_the_others() {
    let host = host("acme");
    let t = admin(&host).await;
    let (sku, name) = (base("Sku-"), base("Amoladora "));
    let first = made(&host, &t, PRODUCTS, json!({ "Name": name, "sku": sku })).await;
    let taken = format!("El SKU «{sku}» ya lo tiene el producto «{name}».");
    let spelled = format!("  {} ", sku.to_uppercase());
    let res = post(
        &host,
        &t,
        PRODUCTS,
        json!({ "Name": "Otra", "sku": spelled }),
    )
    .await;
    res.assert_problem(409, "DUPLICATE_SKU");
    assert_eq!(
        res.body["detail"],
        format!(
            "El SKU «{}» ya lo tiene el producto «{name}».",
            spelled.trim()
        )
    );
    assert_eq!(res.pointers(), ["/data/sku"]);

    let second = made(&host, &t, PRODUCTS, json!({ "Name": "Dos", "sku": "" })).await;
    made(&host, &t, PRODUCTS, json!({ "Name": "Tres", "sku": "" })).await;
    let res = change(&host, &t, PRODUCTS, &second, json!({ "sku": sku })).await;
    res.assert_problem(409, "DUPLICATE_SKU");
    assert_eq!(res.body["detail"], taken);
    change(
        &host,
        &t,
        PRODUCTS,
        &first,
        json!({ "sku": sku.to_lowercase() }),
    )
    .await
    .assert_status(200);

    // Deleted, the SKU is free; restoring it after someone took it says who has it.
    action(&host, &t, PRODUCTS, &first, "delete")
        .await
        .assert_status(204);
    change(&host, &t, PRODUCTS, &second, json!({ "sku": sku }))
        .await
        .assert_status(200);
    let res = action(&host, &t, PRODUCTS, &first, "restore").await;
    res.assert_problem(409, "DUPLICATE_SKU");
    assert_eq!(
        res.body["detail"],
        format!(
            "El SKU «{}» ya lo tiene el producto «Dos».",
            sku.to_lowercase()
        )
    );

    // Another tenant has its own.
    let other = super::host("globex");
    let t2 = admin(&other).await;
    made(&other, &t2, PRODUCTS, json!({ "Name": "G", "sku": sku })).await;

    // Whoever may not read the other one is not told which it is.
    let user = new_user(&host, &t).await;
    let grants = ["products:create", "products.Name:edit", "products.sku:edit"];
    grant(&host, &t, &user, &grants.map(String::from)).await;
    let data = json!({ "Name": "Mine", "sku": sku, "status": "activo" });
    let grants = [
        "products.status:edit",
        "products.stock:edit",
        "products.currency:edit",
        "products.minStock:edit",
    ];
    grant(&host, &t, &user, &grants.map(String::from)).await;
    let res = post(&host, &user, PRODUCTS, data).await;
    res.assert_problem(409, "DUPLICATE_SKU");
    assert_eq!(
        res.body["detail"],
        format!("El SKU «{sku}» ya lo tiene otro producto.")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn repeated_skus_from_before_stay_until_their_sku_is_written() {
    let host = host("acme");
    let t = admin(&host).await;
    let sku = base("Old-");
    let a = made(&host, &t, PRODUCTS, json!({ "Name": "A", "sku": sku })).await;
    let b = made(&host, &t, PRODUCTS, json!({ "Name": "B" })).await;
    // As a database from before the rule holds them.
    let pool = sql().await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SET LOCAL session_replication_role = replica")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("UPDATE custom_object_records SET data = jsonb_set(data, '{sku}', to_jsonb($2::text)) WHERE id = $1")
        .bind(b.parse::<Uuid>().unwrap())
        .bind(&sku)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    for id in [&a, &b] {
        change(
            &host,
            &t,
            PRODUCTS,
            id,
            json!({ "priceCents": 5, "stock": 3 }),
        )
        .await
        .assert_status(200);
    }
    post(&host, &t, PRODUCTS, json!({ "Name": "C", "sku": sku }))
        .await
        .assert_problem(409, "DUPLICATE_SKU");
    change(
        &host,
        &t,
        PRODUCTS,
        &b,
        json!({ "sku": format!("{sku}-2") }),
    )
    .await
    .assert_status(200);
    change(&host, &t, PRODUCTS, &b, json!({ "sku": sku }))
        .await
        .assert_problem(409, "DUPLICATE_SKU");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_creations_at_once_leave_one_product() {
    let host = host("acme");
    let t = admin(&host).await;
    let sku = base("Race-");
    let mut tasks = Vec::new();
    for i in 0..6 {
        let (host, t, sku) = (host.clone(), t.clone(), sku.clone());
        tasks.push(tokio::spawn(async move {
            post(
                &host,
                &t,
                PRODUCTS,
                json!({ "Name": format!("R{i}"), "sku": sku }),
            )
            .await
        }));
    }
    let mut won = 0;
    for task in tasks {
        let res = task.await.unwrap();
        if res.status.as_u16() == 201 {
            won += 1;
        } else {
            res.assert_problem(409, "DUPLICATE_SKU");
        }
    }
    assert_eq!(won, 1);
    // The database refuses it too, whoever writes.
    let again = sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data) \
         SELECT gen_random_uuid(), tenant_id, object_id, data FROM custom_object_records \
         WHERE data ->> 'sku' = $1",
    )
    .bind(&sku)
    .execute(&sql().await)
    .await
    .unwrap_err();
    assert!(again.to_string().contains("product sku taken"), "{again}");
}

/// An import writes many products in one transaction: the guard's locks must not grow with them.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_transaction_writes_thousands_of_products() {
    let host = host("acme");
    let t = admin(&host).await;
    let seed = made(&host, &t, PRODUCTS, json!({ "Name": "Seed" })).await;
    let prefix = base("Bulk-");
    let mut tx = sql().await.begin().await.unwrap();
    let written = sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data) \
         SELECT gen_random_uuid(), tenant_id, object_id, \
                jsonb_build_object('Name', 'Bulk', 'sku', $2::text || g) \
         FROM custom_object_records, generate_series(1, 20000) g WHERE id = $1",
    )
    .bind(seed.parse::<Uuid>().unwrap())
    .bind(&prefix)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(written.rows_affected(), 20000);
    tx.rollback().await.unwrap();
}

/// sellium-records X3: what people type when they have nothing is nobody's twin.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn placeholders_make_no_twins() {
    let host = host("acme");
    let t = admin(&host).await;
    for (phone, identification) in [
        ("0", "0"),
        ("000-000", "00-0.000"),
        ("s/n", "s/n"),
        ("-", "S.N."),
        ("", "SN"),
        ("", "n/a"),
        ("", "NA"),
    ] {
        let data = json!({ "Name": "P", "phone": phone, "identificacion": identification });
        let first = made(&host, &t, CUSTOMERS, data.clone()).await;
        let second = made(&host, &t, CUSTOMERS, data).await;
        for id in [first, second] {
            let found = twins_of(&host, &t, &id).await;
            assert!(found.is_empty(), "{phone} {identification}: {found:?}");
        }
    }
    // A number that only has zeros in it is still a number.
    let number = format!("0{}0", digits());
    let data = json!({ "Name": "P", "phone": number, "identificacion": format!("sn{number}") });
    let first = made(&host, &t, CUSTOMERS, data.clone()).await;
    let second = made(&host, &t, CUSTOMERS, data).await;
    assert_eq!(
        twins_of(&host, &t, &second).await,
        [(
            first,
            vec!["identificacion".to_string(), "phone".to_string()]
        )]
    );
}
