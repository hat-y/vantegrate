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
