//! Product media (T45, migration 0031, ADR-0001 D62): `product_media` forces RLS with the policy
//! pair, stays inside its tenant, lets the app role SELECT, INSERT and UPDATE(position, deleted_at) only,
//! binds every image to a Product record of the SAME tenant (composite FKs: a Customer record, a
//! record of another tenant or a stored object of another module/tenant is refused by the
//! database) and enforces the value CHECKs; the store functions allocate the positions and keep
//! soft-deleted images out of the lists.

use super::orders::{Fx, Tx, fixture};
use super::*;
use vantegrate_core_store::product_media::NewProductMedia;
use vantegrate_core_store::stored_objects::NewStoredObject;

const SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

fn key_of(tenant: Uuid, module: &str) -> String {
    format!("{tenant}/{module}/{}", Uuid::now_v7())
}

async fn stored(tx: &mut Tx, tenant: Uuid, module: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO stored_objects (id, tenant_id, module_key, object_key, content_type, size_bytes, sha256) \
         VALUES ($1, $2, $3, $4, 'image/png', 3, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(module)
    .bind(key_of(tenant, module))
    .bind(SHA)
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

/// The row the store writes: the record's own object id, position given by the caller.
async fn media_row(
    tx: &mut Tx,
    tenant: Uuid,
    product: Uuid,
    stored: Uuid,
    position: i32,
) -> Result<Uuid, sqlx::Error> {
    media_with(
        tx,
        tenant,
        product,
        stored,
        position,
        "image/png",
        3,
        10,
        10,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn media_with(
    tx: &mut Tx,
    tenant: Uuid,
    product: Uuid,
    stored: Uuid,
    position: i32,
    content_type: &str,
    size: i64,
    width: i32,
    height: i32,
    alt: Option<&str>,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO product_media (id, tenant_id, product_id, product_object_id, stored_object_id, \
           position, alt_text, content_type, size_bytes, width, height) \
         SELECT $1, $2, p.id, p.object_id, $4, $5, $6, $7, $8, $9, $10 \
         FROM custom_object_records p WHERE p.id = $3",
    )
    .bind(id)
    .bind(tenant)
    .bind(product)
    .bind(stored)
    .bind(position)
    .bind(alt)
    .bind(content_type)
    .bind(size)
    .bind(width)
    .bind(height)
    .execute(&mut **tx)
    .await
    .map(|_| id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn product_media_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.product_media'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'product_media' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false), // table level: only the two columns below
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.product_media', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "product_media {privilege}");
    }
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT column_name FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'product_media' ORDER BY ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    for column in columns {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.product_media', $1, 'UPDATE')",
        )
        .bind(&column)
        .fetch_one(&pool)
        .await
        .unwrap();
        let allowed = ["position", "deleted_at"].contains(&column.as_str());
        assert_eq!(has, allowed, "UPDATE({column})");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_writes_or_soft_deletes_another_tenants_images() {
    let pool = pool(1).await;
    let acme: Fx = fixture(&pool, "acme").await;
    let globex: Fx = fixture(&pool, "globex").await;
    let mut tx = tx_as(&pool, acme.tenant).await;
    let obj = stored(&mut tx, acme.tenant, "media").await;
    let media = media_row(&mut tx, acme.tenant, acme.product_a, obj, 0)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // A row for another tenant is refused by the WITH CHECK (42501).
    let mut tx = tx_as(&pool, acme.tenant).await;
    let obj2 = stored(&mut tx, acme.tenant, "media").await;
    let err = sqlx::query(
        "INSERT INTO product_media (id, tenant_id, product_id, product_object_id, stored_object_id, \
           position, content_type, size_bytes, width, height) \
         VALUES ($1, $2, $3, $4, $5, 0, 'image/png', 3, 1, 1)",
    )
    .bind(Uuid::now_v7())
    .bind(globex.tenant)
    .bind(globex.product_a)
    .bind(Uuid::now_v7())
    .bind(obj2)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    let mut tx = tx_as(&pool, globex.tenant).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM product_media WHERE id = $1")
        .bind(media)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "globex cannot see acme's image");
    let touched = sqlx::query("UPDATE product_media SET deleted_at = now() WHERE id = $1")
        .bind(media)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(touched, 0, "globex cannot soft-delete acme's image");
    let foreign: i64 =
        sqlx::query_scalar("SELECT count(*) FROM product_media WHERE tenant_id <> $1")
            .bind(globex.tenant)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(foreign, 0);
    drop(tx);

    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM product_media")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no app.tenant_id, no rows");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn an_image_can_only_bind_a_product_record_and_a_media_object_of_its_own_tenant() {
    let pool = pool(1).await;
    let acme: Fx = fixture(&pool, "acme").await;
    let globex: Fx = fixture(&pool, "globex").await;
    let mut tx = tx_as(&pool, acme.tenant).await;
    let media_obj = stored(&mut tx, acme.tenant, "media").await;
    let arconte_obj = stored(&mut tx, acme.tenant, "arconte").await;
    tx.commit().await.unwrap();
    let mut tx = tx_as(&pool, globex.tenant).await;
    let globex_obj = stored(&mut tx, globex.tenant, "media").await;
    tx.commit().await.unwrap();

    // A Customer or an Order record is not a Product: the api-name pin refuses it (23503).
    for (record, what) in [(acme.customer, "customer"), (acme.order, "order")] {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let err = media_row(&mut tx, acme.tenant, record, media_obj, 0)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{what}: {err}");
    }
    // One-connection pool: each failed transaction is dropped before the next opens.
    // An object of another module (chat, Arconte...) cannot be attached to a product.
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = media_row(&mut tx, acme.tenant, acme.product_a, arconte_obj, 0)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "module: {err}");
    drop(tx);
    // Another tenant's product or object, written as acme: the composite FKs name the tenant
    // (the FK check itself is not subject to RLS).
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = sqlx::query(
        "INSERT INTO product_media (id, tenant_id, product_id, product_object_id, stored_object_id, \
           position, content_type, size_bytes, width, height) \
         VALUES ($1, $2, $3, $4, $5, 0, 'image/png', 3, 1, 1)",
    )
    .bind(Uuid::now_v7())
    .bind(acme.tenant)
    .bind(globex.product_a)
    .bind(Uuid::now_v7())
    .bind(media_obj)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "foreign product: {err}"
    );
    drop(tx);
    let mut tx = tx_as(&pool, acme.tenant).await;
    let err = media_row(&mut tx, acme.tenant, acme.product_a, globex_obj, 0)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "foreign object: {err}"
    );

    drop(tx);
    // The legitimate pair works, and one object can back only one image.
    let mut tx = tx_as(&pool, acme.tenant).await;
    media_row(&mut tx, acme.tenant, acme.product_a, media_obj, 0)
        .await
        .unwrap();
    let err = media_row(&mut tx, acme.tenant, acme.product_b, media_obj, 0)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "object reuse: {err}"
    );
}

/// (content type, size, width, height, alt text, position, what).
type Case<'a> = (&'a str, i64, i32, i32, Option<&'a str>, i32, &'a str);

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn value_checks_refuse_bad_types_sizes_dimensions_alt_text_and_repeated_positions() {
    let pool = pool(1).await;
    let acme: Fx = fixture(&pool, "acme").await;
    let ok_alt = "a".repeat(200);
    let too_long = "a".repeat(201);
    let cases: [Case<'_>; 9] = [
        (
            "image/svg+xml",
            3,
            1,
            1,
            None,
            0,
            "type outside the allowlist",
        ),
        ("image/png", 0, 1, 1, None, 0, "empty image"),
        ("image/png", 5_242_881, 1, 1, None, 0, "over 5 MiB"),
        ("image/png", 3, 0, 1, None, 0, "zero width"),
        ("image/png", 3, 1, 0, None, 0, "zero height"),
        ("image/png", 3, 1, 1, Some(""), 0, "empty alt text"),
        (
            "image/png",
            3,
            1,
            1,
            Some(too_long.as_str()),
            0,
            "alt text over 200",
        ),
        ("image/png", 3, 1, 1, None, -1, "negative position"),
        ("text/html", 3, 1, 1, None, 0, "html"),
    ];
    for (content_type, size, w, h, alt, position, what) in cases {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let obj = stored(&mut tx, acme.tenant, "media").await;
        let err = media_with(
            &mut tx,
            acme.tenant,
            acme.product_a,
            obj,
            position,
            content_type,
            size,
            w,
            h,
            alt,
        )
        .await
        .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
    // The boundaries pass: 1 byte, exactly 5 MiB, every allowed type, 200-character alt text.
    let mut tx = tx_as(&pool, acme.tenant).await;
    for (i, (content_type, size)) in [
        ("image/jpeg", 1_i64),
        ("image/png", 5_242_880),
        ("image/webp", 7),
        ("image/gif", 7),
        ("image/avif", 7),
    ]
    .into_iter()
    .enumerate()
    {
        let obj = stored(&mut tx, acme.tenant, "media").await;
        let alt = (i == 0).then_some(ok_alt.as_str());
        media_with(
            &mut tx,
            acme.tenant,
            acme.product_b,
            obj,
            i as i32,
            content_type,
            size,
            1,
            1,
            alt,
        )
        .await
        .unwrap();
    }
    // A position is used once per product.
    let obj = stored(&mut tx, acme.tenant, "media").await;
    let err = media_row(&mut tx, acme.tenant, acme.product_b, obj, 0)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_can_only_move_and_soft_delete_never_delete_or_edit_other_columns() {
    let pool = pool(1).await;
    let acme: Fx = fixture(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme.tenant).await;
    let obj = stored(&mut tx, acme.tenant, "media").await;
    let id = media_row(&mut tx, acme.tenant, acme.product_a, obj, 0)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    for sql in [
        "DELETE FROM product_media WHERE id = $1",
        "UPDATE product_media SET content_type = 'image/gif' WHERE id = $1",
        "UPDATE product_media SET size_bytes = 9 WHERE id = $1",
        "UPDATE product_media SET alt_text = 'x' WHERE id = $1",
        "UPDATE product_media SET product_id = product_id WHERE id = $1",
        "UPDATE product_media SET stored_object_id = stored_object_id WHERE id = $1",
    ] {
        let mut tx = tx_as(&pool, acme.tenant).await;
        let err = sqlx::query(sql)
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
    let mut tx = tx_as(&pool, acme.tenant).await;
    let n = sqlx::query("UPDATE product_media SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn store_functions_allocate_positions_hide_deleted_images_and_stay_in_the_tenant() {
    let raw = pool(1).await;
    let acme_fx: Fx = fixture(&raw, "acme").await;
    let globex_fx: Fx = fixture(&raw, "globex").await;
    drop(raw);
    let store = Store::connect(&url(), 2).await.unwrap();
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
    let product_object: Uuid = {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let id = sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Product'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        id
    };

    // Three images of one product get positions 0, 1, 2 in upload order.
    let mut ids = Vec::new();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for _ in 0..3 {
        let key = key_of(acme.id(), "media");
        let object = tx
            .record_stored_object(&NewStoredObject {
                module_key: "media",
                object_key: &key,
                content_type: "image/png",
                size_bytes: 3,
                sha256: SHA,
                created_by: Some(acme_fx.user),
            })
            .await
            .unwrap();
        let row = tx
            .insert_product_media(&NewProductMedia {
                product_id: acme_fx.product_a,
                product_object_id: product_object,
                stored_object_id: object.id,
                content_type: "image/png",
                size_bytes: 3,
                width: 4,
                height: 5,
                alt_text: Some("alt"),
                created_by: acme_fx.user,
            })
            .await
            .unwrap();
        assert_eq!(
            (row.width, row.height, row.object_key.as_str()),
            (4, 5, key.as_str())
        );
        assert_eq!(row.id.get_version_num(), 7);
        ids.push((row.id, row.position));
    }
    tx.commit().await.unwrap();
    assert_eq!(ids.iter().map(|i| i.1).collect::<Vec<_>>(), [0, 1, 2]);

    // Soft-deleting the middle one hides it everywhere live, keeps its row findable, deletes the
    // stored object too and is a no-op the second time.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(tx.soft_delete_product_media(ids[1].0).await.unwrap());
    assert!(!tx.soft_delete_product_media(ids[1].0).await.unwrap());
    let live = tx.list_product_media(acme_fx.product_a).await.unwrap();
    assert_eq!(
        live.iter().map(|m| m.id).collect::<Vec<_>>(),
        [ids[0].0, ids[2].0]
    );
    let many = tx
        .product_media_for(&[acme_fx.product_a, acme_fx.product_b])
        .await
        .unwrap();
    assert_eq!(
        many.iter().map(|m| m.id).collect::<Vec<_>>(),
        [ids[0].0, ids[2].0]
    );
    let gone = tx
        .find_product_media(ids[1].0)
        .await
        .unwrap()
        .expect("tombstone");
    assert!(gone.deleted_at.is_some());
    assert!(
        tx.find_stored_object(gone.stored_object_id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(tx.product_media_for(&[]).await.unwrap().is_empty());
    tx.commit().await.unwrap();

    // The next image goes after the highest position EVER used: a gap, never a reused number.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let key = key_of(acme.id(), "media");
    let object = tx
        .record_stored_object(&NewStoredObject {
            module_key: "media",
            object_key: &key,
            content_type: "image/jpeg",
            size_bytes: 1,
            sha256: SHA,
            created_by: None,
        })
        .await
        .unwrap();
    let next = tx
        .insert_product_media(&NewProductMedia {
            product_id: acme_fx.product_a,
            product_object_id: product_object,
            stored_object_id: object.id,
            content_type: "image/jpeg",
            size_bytes: 1,
            width: 1,
            height: 1,
            alt_text: None,
            created_by: acme_fx.user,
        })
        .await
        .unwrap();
    assert_eq!(next.position, 3);
    tx.commit().await.unwrap();

    // Another tenant finds none of it and cannot delete it.
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert!(tx.find_product_media(ids[0].0).await.unwrap().is_none());
    assert!(!tx.soft_delete_product_media(ids[0].0).await.unwrap());
    assert!(
        tx.list_product_media(acme_fx.product_a)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        tx.product_media_for(&[acme_fx.product_a, globex_fx.product_a])
            .await
            .unwrap()
            .is_empty()
    );
    tx.commit().await.unwrap();

    // A rolled-back insert leaves nothing and does not consume a position.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let object = tx
        .record_stored_object(&NewStoredObject {
            module_key: "media",
            object_key: &key_of(acme.id(), "media"),
            content_type: "image/png",
            size_bytes: 1,
            sha256: SHA,
            created_by: None,
        })
        .await
        .unwrap();
    tx.insert_product_media(&NewProductMedia {
        product_id: acme_fx.product_b,
        product_object_id: product_object,
        stored_object_id: object.id,
        content_type: "image/png",
        size_bytes: 1,
        width: 1,
        height: 1,
        alt_text: None,
        created_by: acme_fx.user,
    })
    .await
    .unwrap();
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(
        tx.list_product_media(acme_fx.product_b)
            .await
            .unwrap()
            .is_empty()
    );
}
