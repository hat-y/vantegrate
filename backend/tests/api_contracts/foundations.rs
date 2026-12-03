//! Foundations: health endpoints (T7 scope in docs/contracts/ts-baseline-routes.md).

use crate::adapter::Adapter;

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn health_reports_ok_with_uptime_and_iso_timestamp() {
    let a = Adapter::from_env();
    let res = a.get("/api/health").await;
    assert_eq!(res.status, 200);
    assert_eq!(res.body["status"], "ok");
    assert!(
        res.body["uptime"].as_f64().is_some_and(|u| u >= 0.0),
        "uptime: {}",
        res.body
    );
    let ts = res.body["timestamp"]
        .as_str()
        .expect("timestamp is a string");
    // ISO-8601 UTC (D8), e.g. 2026-01-02T03:04:05.678Z
    assert!(
        ts.len() >= 20 && ts.contains('T') && (ts.ends_with('Z') || ts.contains("+00:00")),
        "timestamp: {ts}"
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn livez_reports_alive() {
    let a = Adapter::from_env();
    let res = a.get("/api/livez").await;
    assert_eq!(res.status, 200);
    assert_eq!(res.body["status"], "alive");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn readyz_reports_ready_with_database_up() {
    let a = Adapter::from_env();
    let res = a.get("/api/readyz").await;
    assert_eq!(res.status, 200);
    assert_eq!(res.body["status"], "ready");
    assert_eq!(res.body["db"], "up");
}
