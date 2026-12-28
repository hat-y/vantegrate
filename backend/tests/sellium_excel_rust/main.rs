//! Sellium and Excel (sellium-excel S1-S6) over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenant `acme`). The tenant is shared: every test marks its own records
//! with a unique tag and filters by it.

#[path = "../common/onboarding.rs"]
mod onboarding;
#[path = "../common/raw_http.rs"]
mod raw_http;
#[path = "../common/setup_user.rs"]
mod setup_user;

mod again;
mod busy;
mod categories;
mod export;
mod import;
mod keeping;
mod loads;
mod names;
mod side_effects;
mod values;

use std::io::Cursor;

use calamine::{Data, Reader, Xlsx};
use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) const HOST: &str = "acme.localhost";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: u16,
    pub content_type: String,
    pub disposition: String,
    pub bytes: Vec<u8>,
    pub body: Value,
}

pub(crate) async fn call(
    method: Method,
    path: &str,
    token: &str,
    body: Option<(String, Vec<u8>)>,
) -> Res {
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut request = reqwest::Client::new()
        .request(method, url)
        .header("host", HOST)
        .bearer_auth(token);
    if let Some((content_type, bytes)) = body {
        request = request.header("content-type", content_type).body(bytes);
    }
    let res = request.send().await.expect("request");
    let status = res.status().as_u16();
    let header = |name: &str| {
        res.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string()
    };
    let (content_type, disposition) = (header("content-type"), header("content-disposition"));
    let bytes = res.bytes().await.unwrap().to_vec();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        disposition,
        bytes,
        body,
    }
}

pub(crate) async fn get(path: &str, token: &str) -> Res {
    call(Method::GET, path, token, None).await
}

pub(crate) async fn send(method: Method, path: &str, token: &str, body: Value) -> Res {
    let bytes = serde_json::to_vec(&body).unwrap();
    call(
        method,
        path,
        token,
        Some(("application/json".into(), bytes)),
    )
    .await
}

pub(crate) async fn admin() -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = send(Method::POST, "/api/v1/auth/login", "", body).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) fn tag() -> String {
    format!("x{}", &Uuid::now_v7().simple().to_string()[20..])
}

pub(crate) async fn create(token: &str, object: &str, data: Value) -> String {
    let path = format!("/api/v1/objects/{object}/records");
    let res = send(Method::POST, &path, token, json!({ "data": data })).await;
    assert_eq!(res.status, 201, "{}", res.body);
    res.body["id"].as_str().unwrap().to_string()
}

/// The first sheet of a workbook, row by row.
pub(crate) fn sheet(bytes: &[u8]) -> Vec<Vec<Data>> {
    let mut book: Xlsx<_> = Xlsx::new(Cursor::new(bytes.to_vec())).expect("a workbook");
    let name = book.sheet_names()[0].clone();
    let range = book.worksheet_range(&name).unwrap();
    range.rows().map(<[Data]>::to_vec).collect()
}

pub(crate) fn texts(row: &[Data]) -> Vec<String> {
    row.iter().map(ToString::to_string).collect()
}
