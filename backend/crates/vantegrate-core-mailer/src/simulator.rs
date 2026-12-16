//! An in-process SMTP server for tests (feature `test-util`): accepts any credentials, keeps every
//! message it receives (envelope, subject, decoded text and HTML parts) and can also write each
//! one as a JSON file into a directory, which is how the contract suites read the mail of a
//! server running in another process. It speaks just enough SMTP for `lettre` (EHLO, AUTH PLAIN
//! and LOGIN, MAIL, RCPT, DATA, RSET, NOOP, QUIT). It never relays anything.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

/// What the simulator received for one message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceivedMail {
    /// Envelope sender (`MAIL FROM`).
    pub from: String,
    /// Envelope recipients (`RCPT TO`).
    pub to: Vec<String>,
    pub subject: String,
    /// Names of the top-level message headers, in order (lowercase).
    pub header_names: Vec<String>,
    /// Decoded `text/plain` part.
    pub text: String,
    /// Decoded `text/html` part.
    pub html: String,
    /// `Content-ID` values of inline binary attachments (without surrounding `<...>`).
    pub inline_content_ids: Vec<String>,
}

#[derive(Default)]
struct State {
    mails: Mutex<Vec<ReceivedMail>>,
    auth_attempts: AtomicUsize,
    seq: AtomicUsize,
    sink_dir: Option<PathBuf>,
}

pub struct SmtpSimulator {
    addr: SocketAddr,
    state: Arc<State>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for SmtpSimulator {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl SmtpSimulator {
    /// Listens on a free loopback port.
    pub async fn start() -> Self {
        Self::start_on("127.0.0.1:0".parse().expect("loopback address"), None)
            .await
            .expect("bind the SMTP simulator")
    }

    /// Listens on `addr`; with `sink_dir` every message is also written there as
    /// `<sequence>.json` (`{from, to, subject, text, html}`), atomically.
    pub async fn start_on(addr: SocketAddr, sink_dir: Option<PathBuf>) -> std::io::Result<Self> {
        let listener = TcpListener::bind(addr).await?;
        let addr = listener.local_addr()?;
        let state = Arc::new(State {
            sink_dir,
            ..State::default()
        });
        let shared = state.clone();
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(session(stream, shared.clone()));
            }
        });
        Ok(Self { addr, state, task })
    }

    pub fn port(&self) -> u16 {
        self.addr.port()
    }

    /// Every message received so far, oldest first.
    pub fn received(&self) -> Vec<ReceivedMail> {
        self.state
            .mails
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// How many `AUTH` commands completed.
    pub fn auth_attempts(&self) -> usize {
        self.state.auth_attempts.load(Ordering::SeqCst)
    }
}

/// `MAIL FROM:<a@b> SIZE=1` -> `a@b`.
fn angle_address(line: &str) -> String {
    match (line.find('<'), line.rfind('>')) {
        (Some(s), Some(e)) if s < e => line[s + 1..e].to_string(),
        _ => String::new(),
    }
}

fn parse(raw: &[u8], from: String, to: Vec<String>) -> ReceivedMail {
    let mut mail = ReceivedMail {
        from,
        to,
        subject: String::new(),
        header_names: Vec::new(),
        text: String::new(),
        html: String::new(),
        inline_content_ids: Vec::new(),
    };
    let Ok(parsed) = mailparse::parse_mail(raw) else {
        return mail;
    };
    mail.header_names = parsed
        .headers
        .iter()
        .map(|h| h.get_key().to_ascii_lowercase())
        .collect();
    mail.subject = mailparse::MailHeaderMap::get_first_value(parsed.headers.as_slice(), "Subject")
        .unwrap_or_default();
    let mut stack = vec![&parsed];
    while let Some(part) = stack.pop() {
        if part.subparts.is_empty() {
            match part.ctype.mimetype.as_str() {
                "text/plain" => mail.text = part.get_body().unwrap_or_default(),
                "text/html" => mail.html = part.get_body().unwrap_or_default(),
                _ => {
                    if let Some(cid) = mailparse::MailHeaderMap::get_first_value(
                        part.headers.as_slice(),
                        "Content-ID",
                    ) {
                        let cleaned = cid.trim().trim_start_matches('<').trim_end_matches('>');
                        if !cleaned.is_empty() {
                            mail.inline_content_ids.push(cleaned.to_string());
                        }
                    }
                }
            }
        } else {
            stack.extend(part.subparts.iter());
        }
    }
    mail
}

fn store(state: &State, mail: ReceivedMail) {
    if let Some(dir) = &state.sink_dir {
        let n = state.seq.fetch_add(1, Ordering::SeqCst);
        let json = serde_json::json!({
            "from": mail.from, "to": mail.to, "subject": mail.subject,
            "text": mail.text, "html": mail.html,
        });
        let name = format!("{:012}-{n:06}", unix_nanos());
        let tmp = dir.join(format!(".{name}.tmp"));
        if std::fs::write(&tmp, json.to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, dir.join(format!("{name}.json")));
        }
    }
    state
        .mails
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(mail);
}

fn unix_nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

async fn session(stream: TcpStream, state: Arc<State>) {
    let _ = run(stream, &state).await;
}

async fn run(stream: TcpStream, state: &State) -> std::io::Result<()> {
    let (read, mut write) = stream.into_split();
    let mut lines = BufReader::new(read);
    write.write_all(b"220 simulator ESMTP ready\r\n").await?;
    let (mut from, mut to) = (String::new(), Vec::<String>::new());
    let mut line = String::new();
    loop {
        line.clear();
        if lines.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let cmd = line.trim_end().to_string();
        let upper = cmd.to_ascii_uppercase();
        if upper.starts_with("EHLO") || upper.starts_with("HELO") {
            write
                .write_all(b"250-simulator\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n")
                .await?;
        } else if upper.starts_with("AUTH PLAIN") {
            if cmd.split_whitespace().count() < 3 {
                write.write_all(b"334 \r\n").await?;
                line.clear();
                lines.read_line(&mut line).await?;
            }
            state.auth_attempts.fetch_add(1, Ordering::SeqCst);
            write.write_all(b"235 2.7.0 accepted\r\n").await?;
        } else if upper.starts_with("AUTH LOGIN") {
            write.write_all(b"334 VXNlcm5hbWU6\r\n").await?;
            line.clear();
            lines.read_line(&mut line).await?;
            write.write_all(b"334 UGFzc3dvcmQ6\r\n").await?;
            line.clear();
            lines.read_line(&mut line).await?;
            state.auth_attempts.fetch_add(1, Ordering::SeqCst);
            write.write_all(b"235 2.7.0 accepted\r\n").await?;
        } else if upper.starts_with("MAIL FROM") {
            from = angle_address(&cmd);
            to.clear();
            write.write_all(b"250 2.1.0 ok\r\n").await?;
        } else if upper.starts_with("RCPT TO") {
            to.push(angle_address(&cmd));
            write.write_all(b"250 2.1.5 ok\r\n").await?;
        } else if upper == "DATA" {
            write.write_all(b"354 end with <CRLF>.<CRLF>\r\n").await?;
            let mut raw = Vec::new();
            loop {
                line.clear();
                if lines.read_line(&mut line).await? == 0 {
                    return Ok(());
                }
                if line == ".\r\n" || line == ".\n" {
                    break;
                }
                // Dot-unstuffing.
                let bytes = line.as_bytes();
                raw.extend_from_slice(if bytes.starts_with(b"..") {
                    &bytes[1..]
                } else {
                    bytes
                });
            }
            store(
                state,
                parse(&raw, std::mem::take(&mut from), std::mem::take(&mut to)),
            );
            write.write_all(b"250 2.0.0 queued\r\n").await?;
        } else if upper == "RSET" || upper == "NOOP" {
            write.write_all(b"250 2.0.0 ok\r\n").await?;
        } else if upper == "QUIT" {
            write.write_all(b"221 2.0.0 bye\r\n").await?;
            return Ok(());
        } else {
            write
                .write_all(b"502 5.5.2 command not recognized\r\n")
                .await?;
        }
    }
}
