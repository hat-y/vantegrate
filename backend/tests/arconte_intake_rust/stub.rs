//! A local stand-in for the n8n Arconte workflow. `run-rust.sh` points the server under test at it
//! (`N8N_ARCONTE_WEBHOOK_URL=http://$ARCONTE_STUB_ADDR/webhook/arconte`) and this test process
//! serves it. The model id of each request picks the behavior; every request body is kept so tests
//! can assert what the server sent (`requests_for`).
//!
//! - `read/good`: a clean reading (every field confidence 95), two lines;
//! - `read/low`: the same document with every confidence at 70 and the number at 60;
//! - `ctrl/agree`: a control reading: same values as `read/low` except the total (1200.00), the
//!   number rated 95, the date rated 95;
//! - `slow/*` waits 4 s (the server's timeout is 1.5 s); `fail/http500`, `fail/okfalse`,
//!   `fail/garbage` (200 that is not JSON), `fail/nodoc` (`ok: true` without `campos`).

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub(crate) const WEBHOOK_PATH: &str = "/webhook/arconte";

static LOG: Mutex<Vec<Value>> = Mutex::new(Vec::new());

/// Requests received whose decoded file is exactly `file`, oldest first.
pub(crate) fn requests_for(file: &[u8]) -> Vec<Value> {
    let wanted = base64::engine::general_purpose::STANDARD.encode(file);
    LOG.lock()
        .unwrap()
        .iter()
        .filter(|r| r["base64"] == wanted.as_str())
        .cloned()
        .collect()
}

/// Binds the stub once per test process and serves it on its own thread.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("ARCONTE_STUB_ADDR").expect("ARCONTE_STUB_ADDR is required");
        let listener = StdListener::bind(&addr).unwrap_or_else(|e| panic!("bind {addr}: {e}"));
        listener.set_nonblocking(true).unwrap();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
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
    let (status, text) = if path == WEBHOOK_PATH {
        LOG.lock().unwrap().push(body.clone());
        answer(&body).await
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

fn ok(documento: Value, model: &str) -> (u16, String) {
    let body = json!({
        "ok": true, "documento": documento,
        "procesamiento": {"modelo": model, "tokens_entrada": 100, "tokens_salida": 50,
                          "costo_usd": 0.001, "latencia_ms": 400}
    });
    (200, body.to_string())
}

/// `(value, confidence)` of a field.
fn f(value: Value, confidence: i32) -> Value {
    json!({ "valor": value, "confianza": confidence })
}

/// The invoice every reading describes; `base` is the confidence of most fields.
fn invoice(base: i32, number: (&str, i32), date: (&str, i32), total: Value) -> Value {
    json!({
        "tipoDocumento": "Factura", "letra": "A", "proveedorExterior": false, "codigoQr": false,
        "campos": {
            "proveedorRazonSocial": f(json!("Ferretería Sur S.A."), base),
            "proveedorCuit": f(json!("30712345678"), base),
            "compradorRazonSocial": f(json!("Comercial Sur Austral S.R.L."), base),
            "compradorCuit": f(json!("30-36151743-8"), base),
            "puntoVenta": f(json!("0004"), base),
            "numero": f(json!(number.0), number.1),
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
    match model {
        "read/good" => ok(
            invoice(95, ("00001234", 95), ("2026-06-18", 95), json!(1210)),
            model,
        ),
        "read/low" => ok(
            invoice(70, ("00001234", 60), ("2026-06-18", 70), json!(1210)),
            model,
        ),
        "ctrl/agree" => ok(
            invoice(70, ("00001234", 95), ("18/06/2026", 95), json!(1200)),
            model,
        ),
        "fail/http500" => (500, json!({"error": "boom"}).to_string()),
        "fail/okfalse" => (
            200,
            json!({"ok": false, "error": "rate limited"}).to_string(),
        ),
        "fail/garbage" => (200, "this is not json".to_string()),
        "fail/nodoc" => ok(json!({"total": 1}), model),
        m if m.starts_with("slow/") => {
            tokio::time::sleep(Duration::from_secs(4)).await;
            ok(
                invoice(95, ("1", 95), ("2026-06-18", 95), json!(1210)),
                model,
            )
        }
        _ => (400, json!({"error": "unknown stub model"}).to_string()),
    }
}
