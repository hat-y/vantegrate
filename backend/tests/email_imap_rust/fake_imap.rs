//! A stand-in IMAP server over TLS for `email_imap_rust`: one folder (`INBOX`), one account, the
//! subset of IMAP the reader speaks (`LOGIN`, `EXAMINE`, `UID SEARCH`, `UID FETCH`, `LOGOUT`) and a
//! record of every command received, so tests can prove the client's mailbox is never modified.
//! It behaves like a real server where it matters: `UID SEARCH UID n:*` always includes the last
//! message, `BODY[]` (without PEEK) sets `\Seen`, `STORE`/`COPY`/`EXPUNGE`/`SELECT`... are
//! recorded and refused (a mailbox the reader changed would show in `commands()` and `seen()`).
//!
//! TLS uses the throwaway certificate `run-rust.sh` makes per run (`IMAP_TEST_TLS_DIR`); the server
//! under test trusts its CA through `EMAIL_IMAP_CA_FILE`.
#![allow(deprecated)] // the ring provider has no post-quantum suites

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::ServerConfig;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

struct Message {
    raw: Vec<u8>,
    /// The size the server announces (`RFC822.SIZE`); differs from `raw` to fake a huge mail.
    announced: u32,
}

struct State {
    user: String,
    pass: String,
    uid_validity: u32,
    uid_next: u32,
    messages: BTreeMap<u32, Message>,
    seen: BTreeSet<u32>,
    /// Every command line received, `LOGIN` without its arguments.
    commands: Vec<String>,
    /// How many mails were downloaded (`BODY...[]`), per UID.
    downloads: Vec<u32>,
    /// The server leaves `RFC822.SIZE` out of its answers (it omits it, or cannot be trusted).
    hide_sizes: bool,
    /// UIDs whose FETCH answer carries no body at all (a broken answer, not an empty message).
    no_body: BTreeSet<u32>,
    /// Bytes of body sent per download, by UID.
    sent: Vec<(u32, usize)>,
    /// TCP connections accepted (TLS or not).
    connections: usize,
    /// Bumped by every change the test makes; a session remembers the one it started with.
    version: u64,
    /// The version each finished session started with.
    finished: Vec<u64>,
}

#[derive(Clone)]
pub(crate) struct FakeImap {
    pub port: u16,
    state: Arc<Mutex<State>>,
}

fn acceptor() -> TlsAcceptor {
    let dir = std::env::var("IMAP_TEST_TLS_DIR").expect("IMAP_TEST_TLS_DIR is required");
    let certs: Vec<CertificateDer<'static>> =
        CertificateDer::pem_file_iter(format!("{dir}/server.pem"))
            .unwrap()
            .map(Result::unwrap)
            .collect();
    let key = PrivateKeyDer::from_pem_file(format!("{dir}/server-priv.pem")).unwrap();
    let config =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .unwrap();
    TlsAcceptor::from(Arc::new(config))
}

impl FakeImap {
    /// Starts the server on a free loopback port, with the account `user`/`pass` and an empty INBOX
    /// whose UIDVALIDITY is 1000.
    pub(crate) async fn start(user: &str, pass: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State {
            user: user.to_string(),
            pass: pass.to_string(),
            uid_validity: 1000,
            uid_next: 1,
            messages: BTreeMap::new(),
            seen: BTreeSet::new(),
            commands: Vec::new(),
            downloads: Vec::new(),
            hide_sizes: false,
            no_body: BTreeSet::new(),
            sent: Vec::new(),
            connections: 0,
            version: 0,
            finished: Vec::new(),
        }));
        let acceptor = acceptor();
        let shared = state.clone();
        tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else {
                    return;
                };
                shared.lock().unwrap().connections += 1;
                let (acceptor, state) = (acceptor.clone(), shared.clone());
                tokio::spawn(async move {
                    if let Ok(tls) = acceptor.accept(tcp).await {
                        serve(tls, state).await;
                    }
                });
            }
        });
        Self { port, state }
    }

    fn change<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        let mut s = self.state.lock().unwrap();
        s.version += 1;
        f(&mut s)
    }

    /// Appends a mail; returns its UID.
    pub(crate) fn add_mail(&self, raw: Vec<u8>) -> u32 {
        self.add(raw, None)
    }

    /// Appends a mail that the server announces as `announced` bytes long (a huge one).
    pub(crate) fn add_huge_mail(&self, raw: Vec<u8>, announced: u32) -> u32 {
        self.add(raw, Some(announced))
    }

    fn add(&self, raw: Vec<u8>, announced: Option<u32>) -> u32 {
        self.change(|s| {
            let uid = s.uid_next;
            s.uid_next += 1;
            let announced = announced.unwrap_or(u32::try_from(raw.len()).unwrap());
            s.messages.insert(uid, Message { raw, announced });
            uid
        })
    }

    /// The server renumbers the folder: a new UIDVALIDITY, the old mail gone, UIDs start again at
    /// 1 with `mails`.
    pub(crate) fn renumber(&self, validity: u32, mails: Vec<Vec<u8>>) {
        self.change(|s| {
            s.uid_validity = validity;
            s.messages.clear();
            s.seen.clear();
            s.uid_next = 1;
            for raw in mails {
                let uid = s.uid_next;
                s.uid_next += 1;
                let announced = u32::try_from(raw.len()).unwrap();
                s.messages.insert(uid, Message { raw, announced });
            }
        });
    }

    /// TCP connections the server has accepted so far.
    pub(crate) fn connections(&self) -> usize {
        self.state.lock().unwrap().connections
    }

    /// From now on the server leaves `RFC822.SIZE` out of its answers.
    pub(crate) fn hide_sizes(&self) {
        self.change(|s| s.hide_sizes = true);
    }

    /// The FETCH answer for `uid` carries no body (`true`), or does again (`false`).
    pub(crate) fn omit_body(&self, uid: u32, omit: bool) {
        self.change(|s| {
            if omit {
                s.no_body.insert(uid);
            } else {
                s.no_body.remove(&uid);
            }
        });
    }

    /// The most body bytes the server sent for one download.
    pub(crate) fn max_sent(&self) -> usize {
        self.state
            .lock()
            .unwrap()
            .sent
            .iter()
            .map(|(_, n)| *n)
            .max()
            .unwrap_or(0)
    }

    pub(crate) fn commands(&self) -> Vec<String> {
        self.state.lock().unwrap().commands.clone()
    }

    pub(crate) fn clear_commands(&self) {
        let mut s = self.state.lock().unwrap();
        s.commands.clear();
        s.downloads.clear();
    }

    /// UIDs downloaded (`BODY[]` / `BODY.PEEK[]`) since the last `clear_commands`.
    pub(crate) fn downloads(&self) -> Vec<u32> {
        self.state.lock().unwrap().downloads.clone()
    }

    /// UIDs flagged `\Seen` (only a non-PEEK fetch does it).
    pub(crate) fn seen(&self) -> Vec<u32> {
        self.state.lock().unwrap().seen.iter().copied().collect()
    }

    /// Sessions that started with the current state of the folder and have finished.
    pub(crate) fn finished_sessions(&self) -> usize {
        let s = self.state.lock().unwrap();
        s.finished.iter().filter(|v| **v == s.version).count()
    }

    /// Waits until more sessions than `before` have finished on the current state.
    pub(crate) async fn wait_sessions(&self, before: usize) {
        for _ in 0..240 {
            if self.finished_sessions() > before {
                return;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        panic!(
            "no IMAP session finished within 60 s (commands so far: {:?})",
            self.commands()
        );
    }
}

/// Splits `tag COMMAND args` and unquotes the quoted-string arguments of one line.
fn tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = line.trim_end().chars().peekable();
    while let Some(c) = chars.next() {
        if c == ' ' {
            continue;
        }
        let mut token = String::new();
        if c == '"' {
            while let Some(c) = chars.next() {
                match c {
                    '\\' => token.extend(chars.next()),
                    '"' => break,
                    c => token.push(c),
                }
            }
        } else {
            token.push(c);
            while let Some(&n) = chars.peek() {
                if n == ' ' {
                    break;
                }
                token.push(n);
                chars.next();
            }
        }
        out.push(token);
    }
    out
}

/// Whether `uid` is in a UID set: `a,b`, `a:b` or `a:*`.
fn in_set(set: &str, uid: u32, max: u32) -> bool {
    set.split(',').any(|part| match part.split_once(':') {
        Some((a, b)) => {
            let a = if a == "*" {
                max
            } else {
                a.parse().unwrap_or(0)
            };
            let b = if b == "*" {
                max
            } else {
                b.parse().unwrap_or(0)
            };
            (a.min(b)..=a.max(b)).contains(&uid)
        }
        None => part.parse::<u32>().is_ok_and(|n| n == uid),
    })
}

async fn serve<S>(stream: S, state: Arc<Mutex<State>>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let started = state.lock().unwrap().version;
    let (read, mut write) = tokio::io::split(stream);
    let mut lines = BufReader::new(read);
    let _ = write
        .write_all(b"* OK [CAPABILITY IMAP4rev1] stand-in ready\r\n")
        .await;
    let _ = write.flush().await;
    let mut logged_in = false;
    let mut line = String::new();
    loop {
        line.clear();
        match lines.read_line(&mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let words = tokens(&line);
        let (Some(tag), Some(cmd)) = (words.first(), words.get(1)) else {
            let _ = write.write_all(b"* BAD empty command\r\n").await;
            let _ = write.flush().await;
            continue;
        };
        let verb = cmd.to_uppercase();
        let recorded = if verb == "LOGIN" {
            "LOGIN".to_string()
        } else {
            line.trim_end()
                .split_once(' ')
                .map_or(String::new(), |(_, r)| r.to_string())
        };
        state.lock().unwrap().commands.push(recorded);
        let reply = {
            let mut s = state.lock().unwrap();
            handle(&mut s, &verb, &words, &mut logged_in)
        };
        let done = verb == "LOGOUT";
        let mut out = reply.body;
        out.extend_from_slice(format!("{tag} {}\r\n", reply.status).as_bytes());
        // Without the flush, tokio-rustls may keep the end of a large answer: the reader hangs.
        if write.write_all(&out).await.is_err() || write.flush().await.is_err() || done {
            break;
        }
    }
    let _ = write.shutdown().await;
    state.lock().unwrap().finished.push(started);
}

struct Reply {
    body: Vec<u8>,
    status: String,
}

fn ok(body: Vec<u8>, text: &str) -> Reply {
    Reply {
        body,
        status: format!("OK {text}"),
    }
}

fn no(text: &str) -> Reply {
    Reply {
        body: Vec::new(),
        status: format!("NO {text}"),
    }
}

fn handle(s: &mut State, verb: &str, words: &[String], logged_in: &mut bool) -> Reply {
    match verb {
        "LOGIN" => {
            let (user, pass) = (words.get(2), words.get(3));
            if user == Some(&s.user) && pass == Some(&s.pass) {
                *logged_in = true;
                ok(Vec::new(), "LOGIN completed")
            } else {
                no("[AUTHENTICATIONFAILED] stand-in refused this account")
            }
        }
        "LOGOUT" => ok(b"* BYE stand-in closing\r\n".to_vec(), "LOGOUT completed"),
        _ if !*logged_in => no("log in first"),
        "EXAMINE" if words.get(2).map(String::as_str) == Some("INBOX") => {
            let body = format!(
                "* {} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen \\Deleted)\r\n\
                 * OK [UIDVALIDITY {}] stand-in\r\n* OK [UIDNEXT {}] stand-in\r\n",
                s.messages.len(),
                s.uid_validity,
                s.uid_next
            );
            ok(body.into_bytes(), "[READ-ONLY] EXAMINE completed")
        }
        "EXAMINE" => no("no such folder"),
        "UID" => uid_command(s, words),
        _ => no("this stand-in refuses everything the reader never sends"),
    }
}

fn uid_command(s: &mut State, words: &[String]) -> Reply {
    let sub = words.get(2).map(|w| w.to_uppercase()).unwrap_or_default();
    let max = s.uid_next.saturating_sub(1);
    match sub.as_str() {
        "SEARCH" => {
            // `UID SEARCH UID <set>`
            let set = words.get(4).cloned().unwrap_or_default();
            let mut hit: Vec<u32> = s
                .messages
                .keys()
                .copied()
                .filter(|u| in_set(&set, *u, max))
                .collect();
            // RFC 3501: `n:*` always includes the last message.
            if hit.is_empty() && set.ends_with(":*") {
                hit.extend(s.messages.keys().next_back().copied());
            }
            let list: String = hit.iter().map(|u| format!(" {u}")).collect();
            ok(
                format!("* SEARCH{list}\r\n").into_bytes(),
                "SEARCH completed",
            )
        }
        "FETCH" => {
            let set = words.get(3).cloned().unwrap_or_default();
            let items = words[4..].join(" ").to_uppercase();
            let peek = items.contains("BODY.PEEK[]");
            let body_item = items.contains("BODY[]") || peek;
            let mut out = Vec::new();
            let uids: Vec<u32> = s
                .messages
                .keys()
                .copied()
                .filter(|u| in_set(&set, *u, max))
                .collect();
            for (seq, uid) in s.messages.keys().copied().enumerate() {
                if !uids.contains(&uid) {
                    continue;
                }
                let seq = seq + 1;
                if body_item {
                    if !items.contains("BODY.PEEK[]<") || items.contains("BODY.PEEK[]<0.") {
                        s.downloads.push(uid); // once per mail: its first piece
                    }
                    if s.no_body.contains(&uid) {
                        out.extend_from_slice(format!("* {seq} FETCH (UID {uid})\r\n").as_bytes());
                        continue;
                    }
                    let mut raw = s.messages[&uid].raw.clone();
                    // `BODY.PEEK[]<offset.n>`: at most n bytes from `offset`.
                    let partial = items
                        .split_once("BODY.PEEK[]<")
                        .and_then(|(_, rest)| rest.split_once('>'))
                        .and_then(|(range, _)| range.split_once('.'))
                        .and_then(|(o, n)| {
                            Some((o.parse::<usize>().ok()?, n.parse::<usize>().ok()?))
                        });
                    let name = if let Some((offset, n)) = partial {
                        raw = raw
                            .get(offset.min(raw.len())..)
                            .unwrap_or_default()
                            .to_vec();
                        raw.truncate(n);
                        format!("BODY[]<{offset}>")
                    } else {
                        "BODY[]".to_string()
                    };
                    s.sent.push((uid, raw.len()));
                    if !peek {
                        s.seen.insert(uid);
                    }
                    out.extend_from_slice(
                        format!("* {seq} FETCH (UID {uid} {name} {{{}}}\r\n", raw.len()).as_bytes(),
                    );
                    out.extend_from_slice(&raw);
                    out.extend_from_slice(b")\r\n");
                } else {
                    let size = s.messages[&uid].announced;
                    let line = if s.hide_sizes {
                        format!("* {seq} FETCH (UID {uid})\r\n")
                    } else {
                        format!("* {seq} FETCH (UID {uid} RFC822.SIZE {size})\r\n")
                    };
                    out.extend_from_slice(line.as_bytes());
                }
            }
            ok(out, "FETCH completed")
        }
        _ => no("this stand-in refuses everything the reader never sends"),
    }
}
