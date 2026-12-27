//! Connecting, testing and disconnecting a line with Meta (S29). The server is the test's own: it
//! has a public HTTPS address and talks to the stand-in for Meta served below, which, like Meta,
//! calls that address back before accepting it.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::restart::Server;
use super::*;

const PUBLIC: &str = "https://{slug}.example.test";
const APP_ADDRESS: &str = "https://app.example.test/hook";
const PHONE: &str = "+54 9 11 5555-0000";
const NAME: &str = "Comercio de prueba";

#[derive(Clone, Copy)]
enum Fault {
    KeyRejected,
    Down,
    Refused,
    /// Longer than the server's `META_TIMEOUT_MS`.
    Hang,
    /// Within it: the operation is still running while the test does something else.
    Slow,
    /// Meta does what was asked and its answer arrives too late.
    Lost,
    /// Longer than any call may take, whatever `META_TIMEOUT_MS` says.
    Stall,
    /// A refusal with this error code that is not about the key.
    Code(i64),
}

#[derive(Clone)]
struct Call {
    request: String,
    authorization: String,
    body: Value,
}

#[derive(Default)]
struct Meta {
    calls: Vec<Call>,
    /// By `"METHOD path"`.
    faults: HashMap<String, Fault>,
    accounts: HashMap<String, String>,
    subscribed: HashSet<String>,
    /// Accounts another app is subscribed to.
    others: HashSet<String>,
    /// Own address of each number.
    addresses: HashMap<String, String>,
}

fn meta() -> std::sync::MutexGuard<'static, Meta> {
    static META: OnceLock<Mutex<Meta>> = OnceLock::new();
    META.get_or_init(Mutex::default).lock().unwrap()
}

/// Serves the stand-in once per process; returns its base URL.
fn graph() -> String {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v25.0", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let listener = TcpListener::from_std(listener).unwrap();
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(serve(stream));
                }
            });
        });
        url
    })
    .clone()
}

async fn serve(mut stream: TcpStream) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let (head, body) = loop {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&chunk[..n]);
        let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        let head = String::from_utf8_lossy(&buf[..end]).to_string();
        let length: usize = header_of(&head, "content-length")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if buf.len() >= end + 4 + length {
            break (head, buf[end + 4..].to_vec());
        }
    };
    let mut words = head.split_whitespace();
    let method = words.next().unwrap_or_default().to_string();
    let target = words.next().unwrap_or_default();
    let path = target.split('?').next().unwrap_or_default();
    let path = path.trim_start_matches("/v25.0/").to_string();
    let request = format!("{method} {path}");
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let fault = {
        let mut state = meta();
        state.calls.push(Call {
            request: request.clone(),
            authorization: header_of(&head, "authorization").unwrap_or_default(),
            body: body.clone(),
        });
        state.faults.get(&request).copied()
    };
    let error = |status: u16, code: i64| {
        let e = json!({ "error": { "message": "META-RAW-TEXT", "code": code } });
        (status, e)
    };
    let (status, reply) = match fault {
        Some(Fault::KeyRejected) => error(401, 190),
        Some(Fault::Down) => error(500, 1),
        Some(Fault::Refused) => error(400, 100),
        Some(Fault::Code(code)) => error(403, code),
        Some(Fault::Hang) => {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            error(500, 1)
        }
        Some(Fault::Stall) => {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            error(500, 1)
        }
        Some(Fault::Lost) => {
            let answered = answer(&method, &path, &body).await;
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            answered
        }
        other => {
            if matches!(other, Some(Fault::Slow)) {
                tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            }
            answer(&method, &path, &body).await
        }
    };
    let text = reply.to_string();
    let reply = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn header_of(head: &str, name: &str) -> Option<String> {
    head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.eq_ignore_ascii_case(name).then(|| v.trim().to_string())
    })
}

async fn answer(method: &str, path: &str, body: &Value) -> (u16, Value) {
    let ok = (200, json!({ "success": true }));
    if let Some(account) = path.strip_suffix("/phone_numbers") {
        let number = meta().accounts.get(account).cloned();
        let data: Vec<Value> = number.into_iter().map(|id| json!({ "id": id })).collect();
        return (200, json!({ "data": data }));
    }
    if let Some(account) = path.strip_suffix("/subscribed_apps") {
        let mut state = meta();
        if method == "POST" {
            state.subscribed.insert(account.to_string());
            return ok;
        }
        let app = |id: &str| json!({ "whatsapp_business_api_data": { "id": id } });
        let mut data = Vec::new();
        if state.others.contains(account) {
            data.push(app("APP-OTHER"));
        }
        if state.subscribed.contains(account) {
            data.push(app("APP-OURS"));
        }
        return (200, json!({ "data": data }));
    }
    if path == "app" {
        return (200, json!({ "id": "APP-OURS" }));
    }
    if method == "GET" {
        let own = meta().addresses.get(path).cloned();
        let mut hooks = json!({ "application": APP_ADDRESS });
        if let Some(own) = own {
            hooks["phone_number"] = own.into();
        }
        let info = json!({ "display_phone_number": PHONE, "verified_name": NAME,
            "webhook_configuration": hooks });
        return (200, info);
    }
    let address = body["webhook_configuration"]["override_callback_uri"]
        .as_str()
        .unwrap_or_default();
    if address.is_empty() {
        meta().addresses.remove(path);
        return ok;
    }
    let word = body["webhook_configuration"]["verify_token"]
        .as_str()
        .unwrap_or_default();
    if !subscribes(address, word).await {
        return (
            400,
            json!({ "error": { "message": "callback", "code": 100 } }),
        );
    }
    meta()
        .addresses
        .insert(path.to_string(), address.to_string());
    ok
}

/// Meta's check of a callback address, sent to the server under test.
async fn subscribes(address: &str, word: &str) -> bool {
    let path = address.splitn(4, '/').nth(3).unwrap_or_default();
    let url = format!(
        "http://{}/{path}?hub.mode=subscribe&hub.verify_token={word}&hub.challenge=chal42",
        env("RESTART_ADDR")
    );
    match reqwest::get(url).await {
        Ok(res) => res.status().is_success() && res.text().await.unwrap_or_default() == "chal42",
        Err(_) => false,
    }
}

struct Stage {
    _server: Server,
    log: std::path::PathBuf,
}

async fn stage() -> Stage {
    stage_waiting(2000).await
}

/// A server whose calls to Meta time out after `millis`.
async fn stage_waiting(millis: u32) -> Stage {
    ensure_credentials().await;
    let log = std::env::temp_dir().join(unique("connection-log-"));
    let mut command = Server::webhook(1000);
    command
        .env("PUBLIC_WEB_URL_TEMPLATE", PUBLIC)
        .env("META_GRAPH_BASE_URL", graph())
        .env("META_TIMEOUT_MS", millis.to_string())
        .stdout(std::fs::File::create(&log).unwrap());
    let server = Server::spawn(command).await;
    Stage {
        _server: server,
        log,
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.log);
    }
}

struct Line {
    host: &'static str,
    admin: String,
    id: String,
    phone: String,
    account: String,
    secret: String,
}

impl Line {
    /// A line with its own account and access token, known to the stand-in.
    async fn new(host: &'static str) -> Self {
        let admin = admin(host).await;
        let digits = || (Uuid::now_v7().as_u128() % 10u128.pow(14)).to_string();
        let (phone, account) = (format!("7{}", digits()), format!("8{}", digits()));
        let key = unique("wa_connect_");
        let secret = format!("FAKE-access-{}", unique("v"));
        let path = format!("/api/v1/admin/external-credentials/{key}");
        let body = json!({ "secret": secret });
        api(Method::PUT, host, &path, Some(&admin), Some(body))
            .await
            .assert_status(200);
        let body = json!({ "channel": "Whatsapp", "externalLineId": phone, "displayName": "Connect",
            "accountId": account, "accessTokenCredential": key });
        let path = format!("{CHANNELS}/lines");
        let res = api(Method::POST, host, &path, Some(&admin), Some(body)).await;
        res.assert_status(201);
        assert_eq!(res.json()["state"], "pending", "nothing says it works yet");
        meta().accounts.insert(account.clone(), phone.clone());
        let id = res.json()["id"].as_str().unwrap().to_string();
        Self {
            host,
            admin,
            id,
            phone,
            account,
            secret,
        }
    }

    async fn post(&self, operation: &str) -> Res {
        let path = format!("{CHANNELS}/lines/{}/{operation}", self.id);
        let headers = [("authorization", format!("Bearer {}", self.admin))];
        let base = format!("http://{}", env("RESTART_ADDR"));
        request(&base, Method::POST, self.host, &path, &headers, None).await
    }

    /// The operation's answer, checked for secrets.
    async fn run(&self, operation: &str) -> Value {
        let res = self.post(operation).await;
        res.assert_status(200);
        for hidden in [self.secret.as_str(), &verify_token(self.host), "META-RAW"] {
            assert!(!res.text.contains(hidden), "{}", res.text);
        }
        res.json()
    }

    async fn listed(&self) -> Value {
        let res = api(Method::GET, self.host, CHANNELS, Some(&self.admin), None).await;
        let lines = res.json()["lines"].as_array().unwrap().clone();
        lines.into_iter().find(|l| l["id"] == self.id).unwrap()
    }

    fn address(&self) -> String {
        let slug = slug(self.host);
        format!("https://{slug}.example.test/webhooks/meta/{slug}")
    }

    fn fault(&self, request: &str, fault: Fault) {
        let request = request
            .replace("{phone}", &self.phone)
            .replace("{account}", &self.account);
        meta().faults.insert(request, fault);
    }

    fn heal(&self) {
        meta()
            .faults
            .retain(|k, _| !k.contains(&self.phone) && !k.contains(&self.account));
    }

    /// Calls Meta received for this line, as `"METHOD path"` with placeholders.
    fn calls(&self) -> Vec<Call> {
        meta()
            .calls
            .iter()
            .filter(|c| c.request.contains(&self.phone) || c.request.contains(&self.account))
            .cloned()
            .map(|mut c| {
                c.request = c
                    .request
                    .replace(&self.phone, "{phone}")
                    .replace(&self.account, "{account}");
                c
            })
            .collect()
    }

    fn writes(&self) -> Vec<String> {
        self.calls()
            .into_iter()
            .filter(|c| c.request.starts_with("POST"))
            .map(|c| c.request)
            .collect()
    }

    async fn audit(&self) -> Vec<(String, String)> {
        sqlx::query_as(
            "SELECT action, after::text FROM setup_audit_trail \
             WHERE target_key = $1 AND action NOT IN ('create', 'update') ORDER BY created_at, id",
        )
        .bind(&self.id)
        .fetch_all(&sql().await)
        .await
        .unwrap()
    }

    /// Other suites delete every credential of a tenant, so no line may keep naming one.
    async fn retire(&self) {
        let path = format!("{CHANNELS}/lines/{}", self.id);
        let body = json!({ "accessTokenCredential": null, "isActive": false });
        api(
            Method::PATCH,
            self.host,
            &path,
            Some(&self.admin),
            Some(body),
        )
        .await
        .assert_status(200);
    }
}

/// `key:ok number:failed/number_not_in_account ...`
fn steps(answer: &Value) -> String {
    let steps = answer["steps"].as_array().unwrap();
    let one = |s: &Value| {
        let text = |k: &str| s[k].as_str().unwrap().to_string();
        match s["reason"].as_str() {
            Some(reason) => format!("{}:{}/{reason}", text("step"), text("result")),
            None => format!("{}:{}", text("step"), text("result")),
        }
    };
    steps.iter().map(one).collect::<Vec<_>>().join(" ")
}

const CONNECTED: &str = "key:ok number:ok subscription:ok address:ok";

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn connecting_checks_in_order_and_gives_meta_the_address_of_that_number_only() {
    let stage = stage().await;
    let line = Line::new(ACME).await;

    let answer = line.run("connect").await;
    assert_eq!(steps(&answer), CONNECTED);
    assert_eq!(answer["line"]["state"], "working");
    assert_eq!(answer["line"]["customerPhone"], PHONE);
    assert_eq!(answer["line"]["verifiedName"], NAME);
    assert!(answer["line"]["connectedAt"].is_string());
    assert_eq!(line.listed().await, answer["line"]);

    let calls = line.calls();
    let requests: Vec<&str> = calls.iter().map(|c| c.request.as_str()).collect();
    assert_eq!(
        requests,
        [
            "GET {phone}",
            "GET {account}/phone_numbers",
            "POST {account}/subscribed_apps",
            "POST {phone}"
        ]
    );
    let bearer = format!("Bearer {}", line.secret);
    assert!(calls.iter().all(|c| c.authorization == bearer));
    assert_eq!(calls[2].body, Value::Null, "the subscription has no body");
    let given = &calls[3].body["webhook_configuration"];
    assert_eq!(given["override_callback_uri"], line.address());
    assert_eq!(given["verify_token"], verify_token(ACME));

    let audit = line.audit().await;
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].0, "connect");
    let log = std::fs::read_to_string(&stage.log).unwrap();
    for hidden in [line.secret.as_str(), &verify_token(ACME)] {
        assert!(!audit[0].1.contains(hidden), "{}", audit[0].1);
        assert!(!log.contains(hidden));
    }
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn connecting_stops_at_the_first_failure_and_says_which() {
    let _stage = stage().await;
    let cases = [
        (
            "GET {phone}",
            Fault::KeyRejected,
            "key:failed/key_rejected number:pending subscription:pending address:pending",
        ),
        (
            "GET {phone}",
            Fault::Refused,
            "key:failed/refused number:pending subscription:pending address:pending",
        ),
        (
            "GET {account}/phone_numbers",
            Fault::Down,
            "key:ok number:failed/unavailable subscription:pending address:pending",
        ),
        (
            "POST {account}/subscribed_apps",
            Fault::Refused,
            "key:ok number:ok subscription:failed/refused address:pending",
        ),
        (
            "POST {phone}",
            Fault::Refused,
            "key:ok number:ok subscription:ok address:failed/refused",
        ),
        (
            "POST {phone}",
            Fault::Hang,
            "key:ok number:ok subscription:ok address:failed/unconfirmed",
        ),
    ];
    for (at, fault, expected) in cases {
        let line = Line::new(ACME).await;
        line.fault(at, fault);
        let answer = line.run("connect").await;
        assert_eq!(steps(&answer), expected);
        if !matches!(fault, Fault::Hang) {
            assert_eq!(line.calls().last().unwrap().request, at, "nothing after it");
        }
        let state = match fault {
            Fault::KeyRejected => "rejected",
            _ => "pending",
        };
        assert_eq!(answer["line"]["state"], state, "{expected}");
        assert_eq!(answer["line"]["isActive"], true, "as it was");
        // Healed, the same line connects and nothing is left of the failure.
        line.heal();
        let again = line.run("connect").await;
        assert_eq!(steps(&again), CONNECTED);
        assert_eq!(again["line"]["state"], "working");
        assert_eq!(again["line"]["keyRejectedAt"], Value::Null);
        line.retire().await;
    }

    let line = Line::new(ACME).await;
    meta().accounts.remove(&line.account);
    let answer = line.run("connect").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:failed/number_not_in_account subscription:pending address:pending"
    );
    assert_eq!(line.writes(), Vec::<String>::new());
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_company_without_a_word_or_an_app_secret() {
    let _stage = stage().await;
    let line = Line::new(GLOBEX).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, GLOBEX).await;
    let forget = |kind: &'static str| {
        sqlx::query("DELETE FROM external_credentials WHERE tenant_id = $1 AND provider = $2")
            .bind(tenant)
            .bind(kind)
            .execute(&pool)
    };
    let restore = |kind: &'static str, value: String| {
        let (admin, path) = (&line.admin, format!("{CHANNELS}/credentials/{kind}"));
        async move {
            let body = Some(json!({ "value": value }));
            api(Method::PUT, GLOBEX, &path, Some(admin), body)
                .await
                .assert_status(200);
        }
    };

    // Without the app secret every message would be refused: Meta is not touched.
    forget("meta_cloud_app_secret").await.unwrap();
    let answer = line.run("connect").await;
    assert_eq!(
        steps(&answer),
        "key:pending number:pending subscription:pending address:failed/no_app_secret"
    );
    assert!(line.calls().is_empty());
    restore("app_secret", app_secret(GLOBEX)).await;

    // The word is created before Meta gets the address: the stand-in's check of it passes.
    forget("meta_cloud_verify_token").await.unwrap();
    let res = line.post("connect").await;
    res.assert_status(200);
    assert_eq!(steps(&res.json()), CONNECTED);
    let calls = line.calls();
    let word = calls.last().unwrap().body["webhook_configuration"]["verify_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(word.len() >= 32 && word != verify_token(GLOBEX));
    assert!(!res.text.contains(&word), "{}", res.text);
    restore("verify_token", verify_token(GLOBEX)).await;
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn testing_changes_nothing_in_meta_and_says_whether_events_come_here() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;

    let answer = line.run("test").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:ok subscription:failed/not_subscribed address:pending firstMessage:pending"
    );
    assert_eq!(answer["line"]["state"], "pending");
    // Somebody else's app is not ours.
    meta().others.insert(line.account.clone());
    let answer = line.run("test").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:ok subscription:failed/not_subscribed address:pending firstMessage:pending"
    );
    meta().subscribed.insert(line.account.clone());
    let answer = line.run("test").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:ok subscription:ok address:failed/not_ours firstMessage:pending"
    );
    assert_eq!(answer["line"]["state"], "pending");
    assert_eq!(answer["line"]["customerPhone"], PHONE);

    meta().addresses.insert(line.phone.clone(), line.address());
    let answer = line.run("test").await;
    let ready = "key:ok number:ok subscription:ok address:ok firstMessage";
    assert_eq!(steps(&answer), format!("{ready}:pending"));
    assert_eq!(answer["line"]["state"], "working");
    deliver(
        ACME,
        &inbound(&line.phone, &wa_id(), &wamid(), "hola", "Cliente"),
    )
    .await
    .assert_status(200);
    let answer = line.run("test").await;
    assert_eq!(steps(&answer), format!("{ready}:ok"));
    assert_eq!(line.writes(), Vec::<String>::new(), "reading only");

    // Meta refusing the key marks the line, and a later success clears it.
    line.fault("GET {phone}", Fault::KeyRejected);
    let answer = line.run("test").await;
    assert_eq!(answer["line"]["state"], "rejected");
    line.heal();
    line.fault("GET {phone}", Fault::Down);
    let answer = line.run("test").await;
    assert_eq!(
        answer["line"]["state"], "rejected",
        "Meta down says nothing"
    );
    line.heal();
    assert_eq!(line.run("test").await["line"]["state"], "working");
    assert!(
        line.audit()
            .await
            .iter()
            .all(|(action, _)| action == "test")
    );
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn disconnecting_turns_the_line_off_and_returns_only_our_address() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;
    line.run("connect").await;

    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:ok");
    assert_eq!(answer["line"]["isActive"], false);
    assert_eq!(answer["line"]["state"], "pending");
    let returned = line.calls().pop().unwrap();
    assert_eq!(returned.request, "POST {phone}");
    assert_eq!(
        returned.body,
        json!({ "webhook_configuration": { "override_callback_uri": "" } })
    );
    assert!(!meta().addresses.contains_key(&line.phone));

    let again = line.run("connect").await;
    assert_eq!(steps(&again), CONNECTED);
    assert_eq!(again["line"]["isActive"], true);
    assert_eq!(again["line"]["state"], "working");

    // Meta failing still leaves the line off, and says the address stayed.
    line.fault("POST {phone}", Fault::Down);
    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:failed/unconfirmed");
    assert_eq!(answer["line"]["isActive"], false);
    line.heal();

    // An address that is not ours is left alone.
    let other = "https://elsewhere.example.test/hook";
    meta().addresses.insert(line.phone.clone(), other.into());
    let writes = line.writes().len();
    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:ok/not_ours");
    assert_eq!(line.writes().len(), writes);
    let actions: Vec<String> = line.audit().await.into_iter().map(|a| a.0).collect();
    assert_eq!(
        actions,
        [
            "connect",
            "disconnect",
            "connect",
            "disconnect",
            "disconnect"
        ]
    );
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn one_operation_at_a_time_on_a_line() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;
    line.fault("POST {account}/subscribed_apps", Fault::Slow);

    let second = async {
        wait_until("the first one to reach Meta", 10, || async {
            !line.calls().is_empty()
        })
        .await;
        (line.post("connect").await, line.post("disconnect").await)
    };
    let (first, (connect, disconnect)) = tokio::join!(line.run("connect"), second);
    assert_eq!(steps(&first), CONNECTED);
    for refused in [connect, disconnect] {
        refused.assert_status(409);
        assert_eq!(refused.json()["code"], "CHANNEL_LINE_BUSY");
    }
    assert_eq!(line.writes().len(), 2, "one operation's writes");
    assert_eq!(line.listed().await["isActive"], true);
    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:ok");
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn what_an_operation_depends_on_cannot_be_edited_while_it_runs() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;
    line.fault("POST {account}/subscribed_apps", Fault::Slow);
    let path = format!("{CHANNELS}/lines/{}", line.id);
    let patch = |body: Value| api(Method::PATCH, ACME, &path, Some(&line.admin), Some(body));
    let meanwhile = async {
        wait_until("the operation to reach Meta", 10, || async {
            !line.calls().is_empty()
        })
        .await;
        for body in [
            json!({ "accountId": "123" }),
            json!({ "accessTokenCredential": null }),
            json!({ "isActive": false }),
        ] {
            let res = patch(body).await;
            res.assert_status(409);
            assert_eq!(res.json()["code"], "CHANNEL_LINE_BUSY");
        }
        // Nothing the operation reads: a name, who answers, or a value that stays.
        let same = json!({ "displayName": "Otro", "responder": "people", "isActive": true,
            "accountId": line.account });
        patch(same).await.assert_status(200);
    };
    let (answer, ()) = tokio::join!(line.run("connect"), meanwhile);
    assert_eq!(steps(&answer), CONNECTED);
    assert_eq!(answer["line"]["responder"], "people");
    patch(json!({ "isActive": false })).await.assert_status(200);
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn connecting_by_hand_shows_a_new_word_once() {
    let stage = stage().await;
    let line = Line::new(ACME).await;
    line.run("disconnect").await;

    let res = line.post("manual").await;
    res.assert_status(200);
    let answer = res.json();
    assert_eq!(answer["address"], line.address());
    let word = answer["verifyToken"].as_str().unwrap();
    assert!(word.len() >= 32 && word != verify_token(ACME), "{word}");
    assert_eq!(answer["line"]["isActive"], true);
    assert_eq!(answer["line"]["state"], "pending");
    assert!(subscribes(&line.address(), word).await);
    let other = "not-the-word-of-anybody";
    assert!(!subscribes(&line.address(), other).await);

    let listing = api(Method::GET, ACME, CHANNELS, Some(&line.admin), None).await;
    let audit = line.audit().await;
    assert_eq!(audit.last().unwrap().0, "manual_setup");
    let log = std::fs::read_to_string(&stage.log).unwrap();
    assert!(!listing.text.contains(word) && !log.contains(word));
    assert!(audit.iter().all(|(_, after)| !after.contains(word)));

    // The first message is what shows it worked.
    deliver(
        ACME,
        &inbound(&line.phone, &wa_id(), &wamid(), "hola", "Cliente"),
    )
    .await
    .assert_status(200);
    assert_eq!(line.listed().await["state"], "working");

    let path = format!("{CHANNELS}/credentials/verify_token");
    let body = json!({ "value": verify_token(ACME) });
    api(Method::PUT, ACME, &path, Some(&line.admin), Some(body))
        .await
        .assert_status(200);
    line.retire().await;
}

/// Delivers a customer's message to the line; whether it was stored.
async fn receives(line: &Line) -> bool {
    let wa = wa_id();
    deliver(
        line.host,
        &inbound(&line.phone, &wa, &wamid(), "hola", "Cliente"),
    )
    .await
    .assert_status(200);
    conversation_count(line.host, &wa).await == 1
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn an_answer_that_is_lost_never_leaves_meta_sending_to_a_line_that_is_off() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;
    line.run("connect").await;

    // Meta applied the address: reading it back says so.
    line.run("disconnect").await;
    line.fault("POST {phone}", Fault::Lost);
    let answer = line.run("connect").await;
    assert_eq!(steps(&answer), CONNECTED);
    assert_eq!(answer["line"]["state"], "working");
    assert_eq!(answer["line"]["connectionUnconfirmed"], false);
    assert!(receives(&line).await);
    line.heal();

    // Neither the answer nor the reading back: on, not proven, and said so.
    line.run("disconnect").await;
    line.fault("POST {phone}", Fault::Hang);
    let answer = line.run("connect").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:ok subscription:ok address:failed/unconfirmed"
    );
    assert_eq!(answer["line"]["isActive"], true);
    assert_eq!(answer["line"]["state"], "pending");
    assert_eq!(answer["line"]["connectionUnconfirmed"], true);
    assert!(receives(&line).await);
    line.heal();
    // A test that finds everything right proves it, reading only.
    let off = line.run("disconnect").await;
    assert_eq!(off["line"]["connectionUnconfirmed"], false);
    line.fault("POST {phone}", Fault::Hang);
    line.run("connect").await;
    line.heal();
    meta().addresses.insert(line.phone.clone(), line.address());
    let writes = line.writes().len();
    let answer = line.run("test").await;
    assert_eq!(answer["line"]["isActive"], true);
    assert_eq!(answer["line"]["state"], "working");
    assert_eq!(answer["line"]["connectionUnconfirmed"], false);
    assert_eq!(line.writes().len(), writes);

    // The subscription's answer lost: it is read back and the connection goes on.
    line.run("disconnect").await;
    line.fault("POST {account}/subscribed_apps", Fault::Lost);
    let answer = line.run("connect").await;
    assert_eq!(steps(&answer), CONNECTED);
    line.heal();
    // Lost and not there: the line stays on.
    line.run("disconnect").await;
    meta().subscribed.remove(&line.account);
    line.fault("POST {account}/subscribed_apps", Fault::Down);
    let answer = line.run("connect").await;
    assert_eq!(
        steps(&answer),
        "key:ok number:ok subscription:failed/unconfirmed address:pending"
    );
    assert_eq!(answer["line"]["isActive"], true);
    assert_eq!(answer["line"]["state"], "pending");
    assert_eq!(answer["line"]["connectionUnconfirmed"], true);
    line.heal();
    // A test that finds it is not there settles the doubt: it is just not connected.
    let answer = line.run("test").await;
    assert_eq!(answer["line"]["state"], "pending");
    assert_eq!(answer["line"]["connectionUnconfirmed"], false);
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_line_disconnected_on_purpose_stays_off() {
    let _stage = stage().await;
    let line = Line::new(ACME).await;
    line.run("connect").await;

    // The address was returned although the answer was lost.
    line.fault("POST {phone}", Fault::Lost);
    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:ok");
    line.heal();

    line.run("connect").await;
    line.fault("POST {phone}", Fault::Down);
    let answer = line.run("disconnect").await;
    assert_eq!(steps(&answer), "line:ok address:failed/unconfirmed");
    assert_eq!(answer["line"]["isActive"], false);
    line.heal();
    // Meta still points here and everything checks out: it is off all the same.
    let answer = line.run("test").await;
    assert_eq!(answer["line"]["isActive"], false);
    assert_eq!(answer["line"]["state"], "pending");
    assert!(!receives(&line).await);

    // A connect Meta refuses leaves it as it was.
    for at in ["POST {account}/subscribed_apps", "POST {phone}"] {
        line.fault(at, Fault::Refused);
        assert_eq!(line.run("connect").await["line"]["isActive"], false, "{at}");
        line.heal();
    }
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_server_that_dies_mid_operation_leaves_the_line_on_and_its_lease_lapses() {
    for at in ["POST {account}/subscribed_apps", "POST {phone}"] {
        let first = stage().await;
        let line = Line::new(ACME).await;
        line.run("disconnect").await;
        line.fault(at, Fault::Stall);
        let path = format!(
            "http://{}{CHANNELS}/lines/{}/connect",
            env("RESTART_ADDR"),
            line.id
        );
        let call = reqwest::Client::new()
            .post(path)
            .header("host", line.host)
            .bearer_auth(&line.admin)
            .send();
        let pending = tokio::spawn(call);
        let reached = line.calls().len();
        wait_until("the call to stall", 20, || async {
            let calls = line.calls();
            calls.len() > reached && calls.last().unwrap().request == at
        })
        .await;
        drop(first);
        assert!(pending.await.unwrap().is_err(), "the server died");
        line.heal();
        assert_eq!(line.listed().await["isActive"], true, "{at}");
        assert!(receives(&line).await, "{at}");

        let _second = stage().await;
        let busy = line.post("connect").await;
        busy.assert_status(409);
        sqlx::query(
            "UPDATE channel_lines SET operation_until = now() - interval '1 second' \
             WHERE id = $1::uuid",
        )
        .bind(&line.id)
        .execute(&sql().await)
        .await
        .unwrap();
        assert_eq!(steps(&line.run("connect").await), CONNECTED);
        line.retire().await;
    }
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_call_to_meta_is_bounded_whatever_the_configured_timeout_is() {
    let _stage = stage_waiting(60_000).await;
    let line = Line::new(ACME).await;
    line.fault("GET {phone}", Fault::Stall);
    let started = std::time::Instant::now();
    let answer = line.run("connect").await;
    assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    assert_eq!(answer["steps"][0]["reason"], "unavailable");
    line.heal();
    line.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn what_meta_says_of_a_key_holds_for_every_line_that_uses_it() {
    let _stage = stage().await;
    let first = Line::new(ACME).await;
    let second = Line::new(ACME).await;
    // Both on the first line's credential.
    let key = first.listed().await["accessTokenCredential"].clone();
    let path = format!("{CHANNELS}/lines/{}", second.id);
    let body = json!({ "accessTokenCredential": key });
    api(Method::PATCH, ACME, &path, Some(&first.admin), Some(body))
        .await
        .assert_status(200);
    first.run("connect").await;
    second.run("connect").await;

    // Permissions of the key are not the key.
    for code in [10, 200] {
        first.fault("GET {phone}", Fault::Code(code));
        let answer = first.run("test").await;
        assert_eq!(answer["steps"][0]["reason"], "refused");
        assert_eq!(answer["line"]["state"], "working", "{code}");
        first.heal();
    }

    first.fault("GET {phone}", Fault::KeyRejected);
    first.run("test").await;
    assert_eq!(second.listed().await["state"], "rejected");
    first.heal();
    second.run("test").await;
    assert_eq!(first.listed().await["state"], "working");

    // A new value proves nothing until Meta accepts it.
    let credential = format!(
        "/api/v1/admin/external-credentials/{}",
        key.as_str().unwrap()
    );
    let body = json!({ "secret": first.secret });
    api(
        Method::PUT,
        ACME,
        &credential,
        Some(&first.admin),
        Some(body),
    )
    .await
    .assert_status(200);
    for line in [&first, &second] {
        assert_eq!(line.listed().await["state"], "pending");
    }
    first.run("test").await;
    assert_eq!(second.listed().await["state"], "working");

    // Nor does choosing another credential: the company's, here.
    let body = json!({ "accessTokenCredential": null });
    let res = api(Method::PATCH, ACME, &path, Some(&first.admin), Some(body)).await;
    res.assert_status(200);
    assert_eq!(res.json()["state"], "pending");
    second.run("test").await;
    assert_eq!(second.listed().await["state"], "working");
    for line in [&second, &first] {
        line.retire().await;
    }
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn the_word_shown_before_the_newest_one_works_for_an_hour() {
    let _stage = stage().await;
    let (a, b) = (Line::new(ACME).await, Line::new(ACME).await);
    let word = async |line: &Line| {
        let res = line.post("manual").await;
        res.assert_status(200);
        res.json()["verifyToken"].as_str().unwrap().to_string()
    };
    let (first, second) = (word(&a).await, word(&b).await);
    assert!(subscribes(&a.address(), &first).await);
    assert!(subscribes(&b.address(), &second).await);
    let expired = sqlx::query(
        "UPDATE external_credentials SET previous_until = now() - interval '1 second' \
         WHERE provider = 'meta_cloud_verify_token' AND previous_until > now() \
           AND previous_until <= now() + interval '1 hour' AND tenant_id = $1",
    )
    .bind(tenant_id(&sql().await, ACME).await)
    .execute(&sql().await)
    .await
    .unwrap();
    assert_eq!(expired.rows_affected(), 1);
    assert!(!subscribes(&a.address(), &first).await);
    assert!(subscribes(&b.address(), &second).await);

    let path = format!("{CHANNELS}/credentials/verify_token");
    let body = json!({ "value": verify_token(ACME) });
    api(Method::PUT, ACME, &path, Some(&a.admin), Some(body))
        .await
        .assert_status(200);
    assert!(!subscribes(&a.address(), &second).await, "set by hand");
    a.retire().await;
    b.retire().await;
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_line_turned_off_or_changed_during_a_test_records_no_connection() {
    let _stage = stage().await;
    for change in [json!({ "isActive": false }), json!({ "accountId": "123" })] {
        let line = Line::new(ACME).await;
        assert_eq!(steps(&line.run("connect").await), CONNECTED);
        sqlx::query("UPDATE channel_lines SET connected_at = NULL WHERE id = $1::uuid")
            .bind(&line.id)
            .execute(&sql().await)
            .await
            .unwrap();
        meta().calls.clear();
        line.fault("GET {phone}", Fault::Slow);
        let path = format!("{CHANNELS}/lines/{}", line.id);
        let meanwhile = async {
            wait_until("the test to reach Meta", 10, || async {
                !line.calls().is_empty()
            })
            .await;
            let body = Some(change.clone());
            api(Method::PATCH, ACME, &path, Some(&line.admin), body)
                .await
                .assert_status(200);
        };
        let (answer, ()) = tokio::join!(line.run("test"), meanwhile);
        assert_eq!(answer["line"]["connectedAt"], Value::Null, "{change}");
        assert_eq!(line.listed().await["connectedAt"], Value::Null, "{change}");
        line.heal();
        line.retire().await;
    }
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn saving_the_company_token_does_not_change_a_web_line() {
    ensure_credentials().await;
    let admin = admin(ACME).await;
    let path = format!("{CHANNELS}/lines");
    let body = json!({ "channel": "Web", "externalLineId": unique("web"), "displayName": "Web" });
    let res = api(Method::POST, ACME, &path, Some(&admin), Some(body)).await;
    res.assert_status(201);
    let id = res.json()["id"].as_str().unwrap().to_string();
    // A line from before lines were connected from here shows as working.
    sqlx::query("UPDATE channel_lines SET predates_connect = true WHERE id = $1::uuid")
        .bind(&id)
        .execute(&sql().await)
        .await
        .unwrap();
    let state = || async {
        let res = api(Method::GET, ACME, CHANNELS, Some(&admin), None).await;
        let lines = res.json()["lines"].as_array().unwrap().clone();
        lines.into_iter().find(|l| l["id"] == id).unwrap()["state"].clone()
    };
    assert_eq!(state().await, "working");
    let token = format!("{CHANNELS}/credentials/access_token");
    let body = json!({ "value": format!("FAKE-company-{}", unique("v")) });
    let saved = api(Method::PUT, ACME, &token, Some(&admin), Some(body)).await;
    saved.assert_status(200);
    assert_eq!(state().await, "working");
    let line = format!("{path}/{id}");
    let body = Some(json!({ "isActive": false }));
    api(Method::PATCH, ACME, &line, Some(&admin), body)
        .await
        .assert_status(200);
}
