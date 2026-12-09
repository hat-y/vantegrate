//! Setup audit trail (S30): one row per accepted change with before/after, none for a no-op.

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_change_writes_one_audit_row_and_a_no_op_writes_none() {
    let saved = Saved::of("acme").await;
    force("acme", None).await;
    let h = host("acme");
    let t = admin(&h).await;
    let actor = sub(&t);
    let base = audit_rows("acme").await.len();

    put_currency(&h, &t, "USD").await.assert_status(200);
    let rows = audit_rows("acme").await;
    assert_eq!(rows.len(), base + 1, "first change");
    let last = rows.last().unwrap().clone();
    let (action, before, after, by) = (last.action, last.before, last.after, last.actor);
    assert_eq!(action, "update");
    assert_eq!(
        before,
        Some(json!({ "currency": "ARS" })),
        "before = the effective default"
    );
    assert_eq!(after, Some(json!({ "currency": "USD" })));
    assert_eq!(by, Some(actor));

    // The same value again: 200, no row, no change.
    put_currency(&h, &t, "USD").await.assert_status(200);
    assert_eq!(audit_rows("acme").await.len(), base + 1, "no-op PUT");
    assert_eq!(stored("acme").await.as_deref(), Some("USD"));

    put_currency(&h, &t, "ARS").await.assert_status(200);
    let rows = audit_rows("acme").await;
    assert_eq!(rows.len(), base + 2, "second change");
    let last = rows.last().unwrap().clone();
    let (before, after) = (last.before, last.after);
    assert_eq!(before, Some(json!({ "currency": "USD" })));
    assert_eq!(after, Some(json!({ "currency": "ARS" })));

    // Choosing ARS on a tenant that never chose is a no-op too: nothing stored, nothing audited.
    force("acme", None).await;
    let before_noop = audit_rows("acme").await.len();
    put_currency(&h, &t, "ARS").await.assert_status(200);
    assert_eq!(audit_rows("acme").await.len(), before_noop);
    assert_eq!(stored("acme").await, None);
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_audit_row_belongs_to_the_tenant_that_changed() {
    let (sa, sg) = (Saved::of("acme").await, Saved::of("globex").await);
    force("acme", Some("ARS")).await;
    force("globex", Some("ARS")).await;
    let hg = host("globex");
    let tg = admin(&hg).await;
    let (a_before, g_before) = (
        audit_rows("acme").await.len(),
        audit_rows("globex").await.len(),
    );
    put_currency(&hg, &tg, "USD").await.assert_status(200);
    assert_eq!(audit_rows("acme").await.len(), a_before);
    assert_eq!(audit_rows("globex").await.len(), g_before + 1);
    sa.restore().await;
    sg.restore().await;
}
