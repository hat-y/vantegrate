//! Debounce semantics mirroring the TS inbound batcher (ADR-0001 D44).

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn items_of_the_same_group_inside_the_window_merge_in_arrival_order() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let first = enqueue(&s, &acme, &Item::new(&q, "Web:s1", 1)).await;
    let second = enqueue(&s, &acme, &Item::new(&q, "Web:s1", 2)).await;
    let third = enqueue(&s, &acme, &Item::new(&q, "Web:s1", 3)).await;
    assert!(first.created && !second.created && !third.created);
    assert_eq!(first.job_id, second.job_id);
    assert_eq!(first.job_id, third.job_id);
    assert!(!third.batch_full);
    assert_eq!(count(&s, &acme, &q).await, 1);
    let j = job(&s, &acme, first.job_id).await;
    assert_eq!(j.payload, json!([1, 2, 3]));
    assert_eq!((j.state.as_str(), j.batch_open), ("pending", true));
    assert_eq!(j.dedupe_key.as_deref(), Some("Web:s1"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn fixed_window_is_not_extended_but_trailing_window_is() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let fixed = enqueue(&s, &acme, &Item::new(&q, "fixed", 1)).await;
    let before = job(&s, &acme, fixed.job_id).await.run_at;
    tokio::time::sleep(Duration::from_millis(100)).await;
    enqueue(&s, &acme, &Item::new(&q, "fixed", 2)).await;
    assert_eq!(job(&s, &acme, fixed.job_id).await.run_at, before);

    let mut trailing = Item::new(&q, "trailing", 1);
    trailing.mode = DebounceMode::Trailing;
    let t = enqueue(&s, &acme, &trailing).await;
    let before = job(&s, &acme, t.job_id).await.run_at;
    tokio::time::sleep(Duration::from_millis(100)).await;
    trailing.value = json!(2);
    enqueue(&s, &acme, &trailing).await;
    let after = job(&s, &acme, t.job_id).await.run_at;
    assert!(after > before, "{after} must be later than {before}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_full_batch_is_due_now_and_the_next_item_starts_a_new_job() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let it = |n| {
        let mut i = Item::new(&q, "Web:s1", n);
        i.max_batch = 3;
        i
    };
    let a = enqueue(&s, &acme, &it(1)).await;
    let b = enqueue(&s, &acme, &it(2)).await;
    assert!(!a.batch_full && !b.batch_full);
    // Not due yet: the window is a minute.
    assert!(claim(&s, &acme, &q, 10, LEASE).await.is_empty());
    let c = enqueue(&s, &acme, &it(3)).await;
    assert!(c.batch_full && !c.created);
    let full = job(&s, &acme, a.job_id).await;
    assert_eq!(full.payload, json!([1, 2, 3]));
    assert!(!full.batch_open);
    let d = enqueue(&s, &acme, &it(4)).await;
    assert!(d.created && d.job_id != a.job_id);
    assert_eq!(job(&s, &acme, d.job_id).await.payload, json!([4]));
    // The full batch runs; the new one waits for it (same group) and for its own window.
    let claimed = claim(&s, &acme, &q, 10, LEASE).await;
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].id, a.job_id);
    assert_eq!(claimed[0].payload, json!([1, 2, 3]));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_batch_of_one_is_due_immediately() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let mut i = Item::new(&q, "g", 1);
    i.max_batch = 1;
    let e = enqueue(&s, &acme, &i).await;
    assert!(e.created && e.batch_full);
    let claimed = claim(&s, &acme, &q, 10, LEASE).await;
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].payload, json!([1]));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn different_groups_queues_and_tenants_never_merge() {
    let (s, q, q2) = (store().await, queue(), queue());
    let (acme, globex) = (tenant(&s, "acme").await, tenant(&s, "globex").await);
    let base = enqueue(&s, &acme, &Item::new(&q, "Web:s1", 1)).await;
    let other_group = enqueue(&s, &acme, &Item::new(&q, "Web:s2", 2)).await;
    let other_queue = enqueue(&s, &acme, &Item::new(&q2, "Web:s1", 3)).await;
    let other_tenant = enqueue(&s, &globex, &Item::new(&q, "Web:s1", 4)).await;
    let ids = [base, other_group, other_queue, other_tenant].map(|e| e.job_id);
    for (i, a) in ids.iter().enumerate() {
        assert!(ids.iter().skip(i + 1).all(|b| a != b), "{ids:?}");
    }
    assert_eq!(job(&s, &acme, base.job_id).await.payload, json!([1]));
    assert_eq!(
        job(&s, &globex, other_tenant.job_id).await.payload,
        json!([4])
    );
    assert_eq!(count(&s, &acme, &q).await, 2);
    assert_eq!(count(&s, &globex, &q).await, 1);
}
