//! Indexed fields (T10e1, L102): every record write keeps one typed row per indexed field in
//! `custom_object_field_index` (Salesforce MT_Indexes-style), in the same transaction; fields
//! that are not indexed get none.

use super::*;

type IndexRow = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<bool>,
    bool,
);

async fn index_rows(record: &str) -> Vec<IndexRow> {
    sqlx::query_as(
        "SELECT f.api_name, i.num_value::text, to_char(i.date_value AT TIME ZONE 'UTC', 'YYYY-MM-DD'), \
                i.text_value, i.bool_value, i.deleted \
         FROM custom_object_field_index i JOIN field_definitions f ON f.id = i.field_id \
         WHERE i.record_id = $1 ORDER BY f.api_name",
    )
    .bind(record.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

fn row(
    name: &str,
    num: Option<&str>,
    day: Option<&str>,
    text: Option<&str>,
    flag: Option<bool>,
    deleted: bool,
) -> IndexRow {
    (
        name.to_string(),
        num.map(String::from),
        day.map(String::from),
        text.map(String::from),
        flag,
        deleted,
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_record_write_keeps_the_typed_index_of_its_indexed_fields() {
    let host = host("acme");
    let admin = admin(&host).await;
    let f = |name: &str, kind: &str, indexed: bool| json!({ "apiName": name, "label": name, "kind": kind, "config": {}, "isIndexed": indexed });
    let obj = object(
        &host,
        &admin,
        &[
            f("Qty", "number", true),
            f("Day", "date", true),
            f("Tag", "text", true),
            f("Flag", "boolean", true),
            f("Note", "text", false),
        ],
    )
    .await;
    let data = json!({ "Name": "I", "Qty": 12.5, "Day": "2024-05-01", "Tag": "red", "Flag": true, "Note": "x" });
    let id = id_of(&create(&host, &admin, &obj, data).await);
    assert_eq!(
        index_rows(&id).await,
        [
            row("Day__c", None, Some("2024-05-01"), None, None, false),
            row("Flag__c", None, None, None, Some(true), false),
            row("Qty__c", Some("12.5"), None, None, None, false),
            row("Tag__c", None, None, Some("red"), None, false),
        ]
    );
    // A patch moves the values; a cleared value is NULL, the row stays.
    patch(
        &host,
        &admin,
        &obj,
        &id,
        json!({ "Qty": 3, "Tag": null, "Flag": false }),
    )
    .await
    .assert_status(200);
    assert_eq!(
        index_rows(&id).await,
        [
            row("Day__c", None, Some("2024-05-01"), None, None, false),
            row("Flag__c", None, None, None, Some(false), false),
            row("Qty__c", Some("3"), None, None, None, false),
            row("Tag__c", None, None, None, None, false),
        ]
    );
    // Soft delete and restore carry the flag.
    action(&host, &admin, &obj, &id, "delete")
        .await
        .assert_status(204);
    assert!(index_rows(&id).await.iter().all(|r| r.5));
    action(&host, &admin, &obj, &id, "restore")
        .await
        .assert_status(204);
    assert!(index_rows(&id).await.iter().all(|r| !r.5));
    // A record without values still has its rows (all NULL).
    let bare = id_of(&create(&host, &admin, &obj, json!({ "Name": "Bare" })).await);
    let rows = index_rows(&bare).await;
    assert_eq!(rows.len(), 4);
    assert!(
        rows.iter()
            .all(|r| r.1.is_none() && r.2.is_none() && r.3.is_none() && r.4.is_none())
    );
}

/// L105: a long indexed text never fails the write (the index keeps a 512-character prefix),
/// and an indexed field added later indexes the records that already exist.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn long_values_and_late_indexed_fields_keep_one_row_per_record() {
    let host = host("acme");
    let admin = admin(&host).await;
    let f = |name: &str, kind: &str| json!({ "apiName": name, "label": name, "kind": kind, "config": {}, "isIndexed": true });
    let obj = object(&host, &admin, &[f("Tag", "text"), f("Url", "link")]).await;
    // Incompressible text over the btree row limit (about 2.7 KB).
    let long: String = (0..5000)
        .map(|i| char::from(b'a' + ((i * 7 + i / 3) % 26) as u8))
        .collect();
    let url = format!("https://example.test/{long}");
    let made = create(
        &host,
        &admin,
        &obj,
        json!({ "Name": "Long", "Tag": long, "Url": url }),
    )
    .await;
    made.assert_status(201);
    let id = id_of(&made);
    let got = get(&host, &admin, &obj, &id).await;
    assert_eq!(
        got.body["data"]["Tag"],
        json!(long),
        "the record keeps the full value"
    );
    let lengths: Vec<(String, Option<i32>)> = sqlx::query_as(
        "SELECT f.api_name, length(i.text_value) FROM custom_object_field_index i \
         JOIN field_definitions f ON f.id = i.field_id WHERE i.record_id = $1 ORDER BY f.api_name",
    )
    .bind(id.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert_eq!(
        lengths,
        [
            ("Tag__c".to_string(), Some(512)),
            ("Url__c".to_string(), Some(512))
        ]
    );
    patch(
        &host,
        &admin,
        &obj,
        &id,
        json!({ "Tag": format!("{long}{long}") }),
    )
    .await
    .assert_status(200);

    // A new indexed field: every existing record gets its (empty) row at once.
    let path = format!(
        "{ADMIN_PATH}/objects/{}/fields",
        obj["id"].as_str().unwrap()
    );
    call(
        Method::POST,
        &host,
        &path,
        Some(&admin),
        Some(f("Late", "number")),
    )
    .await
    .assert_status(201);
    let rows = index_rows(&id).await;
    assert_eq!(rows.len(), 3, "{rows:?}");
    assert!(rows.iter().any(|r| r.0 == "Late__c" && r.1.is_none()));
}
