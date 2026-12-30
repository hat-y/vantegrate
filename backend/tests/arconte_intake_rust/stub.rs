//! A local stand-in for OpenRouter. `run-rust.sh` points the server under test at it
//! (`CHAT_OPENROUTER_URL=http://$OPENROUTER_STUB_ADDR`) and this test process serves
//! `/api/v1/chat/completions` and `/api/v1/key`. The model id of each request picks the behavior;
//! every request is kept so tests can assert what the server sent (`requests_for`). It also listens
//! on `OLD_WEBHOOK_ADDR`, when set: the server is configured with that address as the retired
//! Arconte webhook and must never call it (`old_webhook_hits`).
//!
//! - `read/good`: a clean reading (every field confidence 95), two lines. Its supplier CUIT
//!   (30-71234567-1, valid) and its document number come from the file unless it carries the
//!   markers `cuit=<11 digits>` / `number=<8 digits>` (tests that need a known supplier or a
//!   known duplicate key); without a marker the number is derived from the file's bytes, so two
//!   different files are never duplicates of each other;
//! - `read/badtotal`: `read/good` with a total of 1300 (the parts add up to 1210), confidence 95;
//! - `read/marked`: `read/good` with the total the file says (`total=<4 digits>`), 1210 without it;
//!   `read/minor`: `read/good` with another CUIT of the buyer (a datum that counts and is not
//!   serious); a prompt with the words `STUB-READ-BADTOTAL` is answered like `read/badtotal`;
//! - `read/low`: the same document with every confidence at 70 and the number at 60;
//! - `hold/good` answers `read/good` once `release(true)` is called (`hold/429` refuses then); `dear/good` is `read/good`
//!   costing US$ 0,05; `nocost/good` says no cost; `nul/good` puts NULs in the provider's names;
//! - `ctrl/agree`: a control reading: same values as `read/low` except the total (1200.00), the
//!   number rated 95, the date rated 95;
//! - `fence/json`, `fence/plain`: `read/good` inside a ``` fence, with and without the word `json`;
//! - `slow/*` waits 12 s (longer than the 10 s minimum of the `timeoutSec` setting); `fail/<status>`
//!   answers that HTTP status with a text of its own, `fail/okfalse` (200 with an `error`),
//!   `fail/garbage` (200 that is not JSON), `fail/prose` (an answer that is not JSON), `fail/nodoc`
//!   (JSON without `campos`).

use std::net::TcpListener as StdListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const COMPLETIONS_PATH: &str = "/api/v1/chat/completions";
const KEY_PATH: &str = "/api/v1/key";
/// What the provider writes in a refusal: it must never reach the person or a log.
pub(crate) const PROVIDER_TEXT: &str = "SECRET-PROVIDER-TEXT";

static LOG: Mutex<Vec<Value>> = Mutex::new(Vec::new());
/// `(model id, behavior it takes)`: see [`behaves`].
static ALIASES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// From now on the model `id` answers like `behavior` (one of the ids above). For routes that only
/// take models of the catalogue, whatever catalogue the server happens to have loaded.
#[allow(dead_code)] // the stand-in is shared by suites that do not use it
pub(crate) fn behaves(id: &str, behavior: &str) {
    let mut aliases = ALIASES.lock().unwrap();
    aliases.retain(|(known, _)| known != id);
    aliases.push((id.to_string(), behavior.to_string()));
}
static OLD_WEBHOOK: AtomicUsize = AtomicUsize::new(0);
static RELEASED: AtomicBool = AtomicBool::new(false);

/// Whether the calls to `hold/good` wait: they do from `release(false)` until `release(true)`.
#[allow(dead_code)] // the stand-in is shared by suites that hold nothing
pub(crate) fn release(open: bool) {
    RELEASED.store(open, Ordering::SeqCst);
}

/// Requests received whose decoded file is exactly `file`, oldest first: `model`, `prompt`, `mime`,
/// `base64`, `authorization` and the whole `body`.
pub(crate) fn requests_for(file: &[u8]) -> Vec<Value> {
    let wanted = base64::engine::general_purpose::STANDARD.encode(file);
    LOG.lock()
        .unwrap()
        .iter()
        .filter(|r| r["base64"] == wanted.as_str())
        .cloned()
        .collect()
}

/// Calls received on the retired webhook's address.
#[allow(dead_code)] // the stand-in is shared by suites that do not count them
pub(crate) fn old_webhook_hits() -> usize {
    OLD_WEBHOOK.load(Ordering::SeqCst)
}

fn bind(addr: &str) -> StdListener {
    let listener = StdListener::bind(addr).unwrap_or_else(|e| panic!("bind {addr}: {e}"));
    listener.set_nonblocking(true).unwrap();
    listener
}

/// Binds the stub once per test process and serves it on its own thread.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("OPENROUTER_STUB_ADDR").expect("OPENROUTER_STUB_ADDR is required");
        let listener = bind(&addr);
        let old = std::env::var("OLD_WEBHOOK_ADDR").ok().map(|a| bind(&a));
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                if let Some(old) = old {
                    let old = TcpListener::from_std(old).unwrap();
                    tokio::spawn(async move {
                        loop {
                            if old.accept().await.is_ok() {
                                OLD_WEBHOOK.fetch_add(1, Ordering::SeqCst);
                            }
                        }
                    });
                }
                let listener = TcpListener::from_std(listener).unwrap();
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        continue;
                    };
                    tokio::spawn(async move {
                        let _ = serve(stream).await;
                    });
                }
            });
        });
    });
}

/// The members of a request the tests assert on, taken from what the server really sent.
fn seen(body: &Value, authorization: &str) -> Value {
    let content = &body["messages"][0]["content"];
    let url = content[1]["file"]["file_data"]
        .as_str()
        .or_else(|| content[1]["image_url"]["url"].as_str())
        .unwrap_or_default();
    let (mime, base64) = url
        .strip_prefix("data:")
        .and_then(|u| u.split_once(";base64,"))
        .unwrap_or_default();
    json!({
        "model": body["model"], "prompt": content[0]["text"], "mime": mime, "base64": base64,
        "authorization": authorization, "body": body,
    })
}

async fn serve(mut stream: TcpStream) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let head_end = loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let path = head
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .to_string();
    let length = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse::<usize>().ok())?
        })
        .unwrap_or(0);
    while buf.len() < head_end + length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: Value = serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
    let authorization = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("authorization")
                .then(|| v.trim().to_string())
        })
        .unwrap_or_default();
    let (status, text) = if path == COMPLETIONS_PATH {
        let request = seen(&body, &authorization);
        LOG.lock().unwrap().push(request.clone());
        answer(&request).await
    } else if path == KEY_PATH {
        (200, "{}".to_string())
    } else {
        (404, "{}".to_string())
    };
    let reply = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(reply.as_bytes()).await?;
    stream.shutdown().await
}

fn completion(content: &str, model: &str) -> (u16, String) {
    let body = json!({
        "model": model,
        "provider": "Stub Provider",
        "choices": [{"message": {"role": "assistant", "content": content}}],
        "usage": {"prompt_tokens": 100, "completion_tokens": 50, "cost": 0.001}
    });
    (200, body.to_string())
}

fn ok(documento: Value, model: &str) -> (u16, String) {
    completion(&documento.to_string(), model)
}

/// `(value, confidence)` of a field.
fn f(value: Value, confidence: i32) -> Value {
    json!({ "valor": value, "confianza": confidence })
}

/// The text after `key` in the file the request carries, when it is `len` digits.
fn marker(body: &Value, key: &str, len: usize) -> Option<String> {
    let file = base64::engine::general_purpose::STANDARD
        .decode(body["base64"].as_str().unwrap_or_default())
        .ok()?;
    let text = String::from_utf8_lossy(&file).to_string();
    let rest = text.split(key).nth(1)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (digits.len() == len).then_some(digits)
}

/// `(document number, supplier CUIT)` of the invoice in the request's file.
fn identity(body: &Value) -> (String, String) {
    let number = marker(body, "number=", 8).unwrap_or_else(|| {
        // FNV-1a of the file: stable per file, different between files.
        let mut h: u64 = 0xcbf29ce484222325;
        for b in body["base64"].as_str().unwrap_or_default().bytes() {
            h = (h ^ u64::from(b)).wrapping_mul(0x100000001b3);
        }
        format!("{:08}", h % 100_000_000)
    });
    let cuit = marker(body, "cuit=", 11).unwrap_or_else(|| "30712345671".to_string());
    (number, cuit)
}

/// The invoice every reading describes; `base` is the confidence of most fields.
fn invoice(
    base: i32,
    id: &(String, String),
    number_confidence: i32,
    date: (&str, i32),
    total: Value,
) -> Value {
    json!({
        "tipoDocumento": "Factura", "letra": "A", "proveedorExterior": false, "codigoQr": false,
        "campos": {
            "proveedorRazonSocial": f(json!("Ferretería Sur S.A."), base),
            "proveedorCuit": f(json!(id.1), base),
            "compradorRazonSocial": f(json!("Comercial Sur Austral S.R.L."), base),
            "compradorCuit": f(json!("30-36151743-8"), base),
            "puntoVenta": f(json!("0004"), base),
            "numero": f(json!(id.0), number_confidence),
            "fechaEmision": f(json!(date.0), date.1),
            "fechaVencimiento": f(Value::Null, 0),
            "condicionVenta": f(json!("Contado"), base),
            "moneda": f(json!("ARS"), base),
            "netoGravado": f(json!(1000), base),
            "noGravado": f(json!(0), base),
            "iva": f(json!(210), base),
            "percepciones": f(json!(0), base),
            "total": f(total, base),
            "cae": f(json!("70123456789012"), base),
            "caeVencimiento": f(json!("2026-06-28"), base)
        },
        "lineas": [
            {"codigo": "T-10", "descripcion": "Tornillos 10 mm", "cantidad": 10, "unidad": "u",
             "precioUnitario": 50, "alicuotaIva": 21, "importe": 500},
            {"codigo": "F-01", "descripcion": "Flete", "cantidad": 1, "unidad": "sv",
             "precioUnitario": 500, "alicuotaIva": 21, "importe": 500}
        ],
        "observaciones": "Sello de recibido a mano"
    })
}

async fn answer(body: &Value) -> (u16, String) {
    let model = body["model"].as_str().unwrap_or_default();
    let id = identity(body);
    let good = || invoice(95, &id, 95, ("2026-06-18", 95), json!(1210));
    let behavior = ALIASES
        .lock()
        .unwrap()
        .iter()
        .find(|(known, _)| known == model)
        .map(|(_, behavior)| behavior.clone());
    let prompt = body["prompt"].as_str().unwrap_or_default();
    let behavior = match prompt.contains("STUB-READ-BADTOTAL") {
        true => "read/badtotal",
        false => behavior.as_deref().unwrap_or(model),
    };
    match behavior {
        "read/good" => ok(good(), model),
        "hold/good" => {
            while !RELEASED.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            ok(good(), model)
        }
        // Refused without a charge, once `release(true)` is called.
        "hold/429" => {
            while !RELEASED.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            (
                429,
                json!({"error": {"message": PROVIDER_TEXT}}).to_string(),
            )
        }
        // A reading whose cost the provider does not say.
        "nocost/good" => {
            let (status, text) = ok(good(), model);
            (status, text.replace(",\"cost\":0.001", ""))
        }
        // NUL characters in the names the provider gives.
        "nul/good" => {
            let (status, text) = ok(good(), "nul\u{0}model");
            (status, text.replace("Stub Provider", "Stub\\u0000Provider"))
        }
        // A reading that costs US$ 0,05.
        "dear/good" => {
            let (status, text) = ok(good(), model);
            (status, text.replace("\"cost\":0.001", "\"cost\":0.05"))
        }
        "read/badtotal" => ok(invoice(95, &id, 95, ("2026-06-18", 95), json!(1300)), model),
        "read/marked" => {
            let total = marker(body, "total=", 4).and_then(|t| t.parse::<i64>().ok());
            let total = json!(total.unwrap_or(1210));
            ok(invoice(95, &id, 95, ("2026-06-18", 95), total), model)
        }
        "read/minor" => {
            let (status, text) = ok(good(), model);
            (status, text.replace("30-36151743-8", "30-11111111-8"))
        }
        "read/low" => ok(invoice(70, &id, 60, ("2026-06-18", 70), json!(1210)), model),
        "ctrl/agree" => ok(invoice(70, &id, 95, ("18/06/2026", 95), json!(1200)), model),
        "fence/json" => completion(&format!("```json\n{}\n```", good()), model),
        "fence/plain" => completion(&format!("```\n{}\n```\n", good()), model),
        "fail/okfalse" => (
            200,
            json!({"error": {"message": PROVIDER_TEXT}}).to_string(),
        ),
        "fail/garbage" => (200, "this is not json".to_string()),
        "fail/cut" => (
            200,
            json!({"model": model, "choices": [{"finish_reason": "length",
                "message": {"content": "{\"tipoDocumento\":\"Factura\",\"lineas\":[{"}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 50, "cost": 0.001}})
            .to_string(),
        ),
        "fail/prose" => completion("No pude leer el documento.", model),
        "fail/nodoc" => ok(json!({"total": 1}), model),
        m if m.starts_with("slow/") => {
            tokio::time::sleep(Duration::from_secs(12)).await;
            ok(good(), model)
        }
        m => match m.strip_prefix("fail/").and_then(|s| s.parse::<u16>().ok()) {
            Some(status) => (
                status,
                json!({"error": {"code": status, "message": PROVIDER_TEXT}}).to_string(),
            ),
            None => (
                400,
                json!({"error": {"message": "unknown stub model"}}).to_string(),
            ),
        },
    }
}
