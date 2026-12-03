//! SIGINT and SIGTERM both trigger shutdown. Real signals are sent to this test process, which
//! is why this lives in its own test binary (process-wide handlers).

use std::process::Command;
use std::time::Duration;

use vantegrate_core_api::shutdown::signal_listener;

fn send(signal: &str) {
    let status = Command::new("kill")
        .args([&format!("-{signal}"), &std::process::id().to_string()])
        .status()
        .unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn sigterm_and_sigint_both_resolve_the_listener() {
    for (sent, expected) in [("TERM", "SIGTERM"), ("INT", "SIGINT")] {
        let listener = signal_listener().unwrap(); // handlers installed before sending
        send(sent);
        let got = tokio::time::timeout(Duration::from_secs(5), listener)
            .await
            .unwrap_or_else(|_| panic!("{sent} did not trigger shutdown"));
        assert_eq!(got, expected);
    }
}
