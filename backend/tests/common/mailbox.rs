//! The mail the servers under test "sent": the contract runner starts the `smtp_sink` example (the
//! mailer crate's SMTP simulator) and points every test server's SMTP settings at it, so no test
//! ever reaches a real mail server. The sink writes one JSON file per message into
//! `SMTP_SINK_DIR`; these helpers read them by recipient.

// Shared by several test targets; each uses a subset of the helpers.
#![allow(dead_code)]

use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct Mail {
    pub to: Vec<String>,
    pub subject: String,
    pub text: String,
    pub html: String,
}

fn sink_dir() -> PathBuf {
    PathBuf::from(std::env::var("SMTP_SINK_DIR").expect("SMTP_SINK_DIR is required"))
}

/// Every message sent to `email` so far, oldest first.
pub fn mails_to(email: &str) -> Vec<Mail> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(sink_dir())
        .expect("read the sink directory")
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .filter_map(|p| std::fs::read(p).ok())
        .filter_map(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
        .filter_map(|v| {
            let to: Vec<String> = v["to"]
                .as_array()?
                .iter()
                .filter_map(|t| t.as_str().map(str::to_string))
                .collect();
            if !to.iter().any(|t| t.eq_ignore_ascii_case(email)) {
                return None;
            }
            Some(Mail {
                to,
                subject: v["subject"].as_str()?.to_string(),
                text: v["text"].as_str()?.to_string(),
                html: v["html"].as_str()?.to_string(),
            })
        })
        .collect()
}

/// Waits (up to 10 s) until at least `n` messages reached `email`; returns all of them.
pub async fn wait_for_mails(email: &str, n: usize) -> Vec<Mail> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let got = mails_to(email);
        if got.len() >= n || Instant::now() > deadline {
            assert!(
                got.len() >= n,
                "expected {n} mail(s) for {email}, got {}",
                got.len()
            );
            return got;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// The link token of a message: what follows `token=` in the text part.
pub fn token_of(mail: &Mail) -> String {
    let after = mail
        .text
        .split("token=")
        .nth(1)
        .unwrap_or_else(|| panic!("no link in the mail: {}", mail.text));
    after
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

/// The first `http(s)://` URL of the text part.
pub fn link_of(mail: &Mail) -> String {
    mail.text
        .split_whitespace()
        .find(|w| w.starts_with("http://") || w.starts_with("https://"))
        .unwrap_or_else(|| panic!("no URL in the mail: {}", mail.text))
        .to_string()
}
