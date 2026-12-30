//! A company of its own per test: its licences, its users, its cases.

use std::time::Duration;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

use super::stub;

pub const TESTS: &str = "/api/v1/admin/lab/tests";
pub const CASES: &str = "/api/v1/admin/lab/cases";
pub const SETTINGS: &str = "/api/v1/admin/lab/settings";
pub const LAB: &str = "tool.agent-lab:execute";
pub const RUN: &str = "tool.agent-lab-run:execute";
pub const SET: &str = "tool.agent-lab-settings:execute";
pub const REVIEWS: &str = "/api/v1/admin/lab/cases/reviews";
pub const CUIT: &str = "30712345671";

pub fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub struct Res {
    pub status: StatusCode,
    pub body: Value,
}

impl Res {
    pub fn ok(&self, status: u16) -> &Value {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        &self.body
    }

    pub fn refused(&self, status: u16, code: &str) -> &Value {
        let body = self.ok(status);
        assert_eq!(body["code"], code, "{body}");
        body
    }
}

fn key(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[16..])
}

pub struct Company {
    pub host: String,
    pub pool: PgPool,
    pub id: Uuid,
    /// Somebody who may use the Laboratory.
    pub token: String,
}

/// A case of the company as it was created.
pub struct Case {
    pub id: String,
    pub file: Vec<u8>,
}

impl Company {
    /// A company with Arconte, which reads with `read/good`.
    pub async fn new() -> Company {
        let mut company = Company::bare(&["arconte"]).await;
        sqlx::query(
            "INSERT INTO arconte_settings (tenant_id, reading_models) \
             VALUES ($1, ARRAY['read/good'])",
        )
        .bind(company.id)
        .execute(&company.pool)
        .await
        .unwrap();
        company.token = company.user(&[LAB, RUN, SET]).await;
        company
    }

    pub async fn bare(modules: &[&str]) -> Company {
        stub::ensure();
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
            .await
            .unwrap();
        let (id, slug) = (Uuid::now_v7(), key("labt"));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'lab fixture')")
            .bind(id)
            .bind(&slug)
            .execute(&pool)
            .await
            .unwrap();
        for module in modules {
            sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2)")
                .bind(id)
                .bind(module)
                .execute(&pool)
                .await
                .unwrap();
        }
        Company {
            host: format!("{slug}.localhost"),
            pool,
            id,
            token: String::new(),
        }
    }

    /// A new user holding exactly `grants` (`tool.x:execute` or `setup:manage`).
    pub async fn user(&self, grants: &[&str]) -> String {
        let (user, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
             SELECT $1, $2, $3, password_hash, 'Lab', true FROM users \
             WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4",
        )
        .bind(user)
        .bind(self.id)
        .bind(&email)
        .bind(env("CONTRACT_USERNAME"))
        .execute(&self.pool)
        .await
        .unwrap();
        let set = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Lab')",
        )
        .bind(set)
        .bind(self.id)
        .bind(key("set-"))
        .execute(&self.pool)
        .await
        .unwrap();
        for grant in grants {
            let (kind, name, mask) = match grant.split_once('.') {
                Some(("tool", rest)) => ("tool", rest.trim_end_matches(":execute"), 1024),
                _ => ("setup", "setup", 512),
            };
            sqlx::query(
                "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, \
                 resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)",
            )
            .bind(Uuid::now_v7())
            .bind(self.id)
            .bind(set)
            .bind(kind)
            .bind(name)
            .bind(mask)
            .execute(&self.pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) \
             VALUES ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(self.id)
        .bind(user)
        .bind(set)
        .execute(&self.pool)
        .await
        .unwrap();
        let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
        let res = self
            .call(Method::POST, "/api/v1/auth/login", None, Some(body))
            .await;
        res.ok(200)["accessToken"].as_str().unwrap().to_string()
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Res {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
        let mut b = client.request(method, url).header("host", &self.host);
        if let Some(t) = token {
            b = b.bearer_auth(t);
        }
        if let Some(j) = body {
            b = b.json(&j);
        }
        let res = b.send().await.expect("request");
        let status = res.status();
        let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
        Res { status, body }
    }

    pub async fn get(&self, path: &str) -> Res {
        self.call(Method::GET, path, Some(&self.token), None).await
    }

    pub async fn post(&self, path: &str, body: Value) -> Res {
        self.call(Method::POST, path, Some(&self.token), Some(body))
            .await
    }

    /// A case of the invoice `number`, expecting what `read/good` reads from its file, with
    /// `change` applied to the values.
    pub async fn case_with(&self, number: u32, severe: bool, change: &[(&str, &str)]) -> Case {
        self.case_of(number, severe, change, "").await
    }

    /// [`Company::case_with`] with `markers` for the stand-in in the file.
    pub async fn case_of(
        &self,
        number: u32,
        severe: bool,
        change: &[(&str, &str)],
        markers: &str,
    ) -> Case {
        let line = |code: &str, description: &str, quantity: &str, unit: &str, price: &str| {
            json!({ "lineNumber": 1, "code": code, "description": description,
                "quantity": quantity, "unit": unit, "unitPrice": price, "vatRate": "21",
                "amount": "500" })
        };
        let lines = json!([
            line("T-10", "Tornillos 10 mm", "10", "u", "50"),
            line("F-01", "Flete", "1", "sv", "500"),
        ]);
        self.case_posted(number, severe, change, markers, lines)
            .await
    }

    /// [`Company::case_of`] expecting `lines` instead of the ones `read/good` reads.
    pub async fn case_posted(
        &self,
        number: u32,
        severe: bool,
        change: &[(&str, &str)],
        markers: &str,
        lines: Value,
    ) -> Case {
        let number = format!("{number:08}");
        let file = vantegrate_core_qr::test_util::pdf(
            &format!("cuit={CUIT} number={number} {markers} {}", key("f")),
            &[],
        );
        let mut fields = vec![
            ("documentType", "Factura"),
            ("letter", "A"),
            ("supplierName", "Ferretería Sur S.A."),
            ("supplierTaxId", CUIT),
            ("buyerName", "Comercial Sur Austral S.R.L."),
            ("buyerTaxId", "30-36151743-8"),
            ("pointOfSale", "0004"),
            ("documentNumber", number.as_str()),
            ("issueDate", "2026-06-18"),
            ("paymentTerms", "Contado"),
            ("currency", "ARS"),
            ("netAmount", "1000"),
            ("nonTaxedAmount", "0"),
            ("vatAmount", "210"),
            ("perceptionsAmount", "0"),
            ("totalAmount", "1210"),
            ("cae", "70123456789012"),
            ("caeDueDate", "2026-06-28"),
        ];
        for (field, value) in change {
            fields.retain(|(f, _)| f != field);
            fields.push((field, value));
        }
        let body = json!({
            "base64": base64::engine::general_purpose::STANDARD.encode(&file),
            "fileName": "factura.pdf", "severe": severe, "reading": null,
            "fields": fields.iter().map(|(f, v)| json!({ "field": f, "value": v }))
                .collect::<Vec<_>>(),
            "lines": lines,
        });
        let out = self.post(CASES, body).await;
        let id = out.ok(201)["summary"]["id"].as_str().unwrap().to_string();
        Case { id, file }
    }

    pub async fn case(&self, number: u32) -> Case {
        self.case_with(number, false, &[]).await
    }

    /// Moves every one of `cases` to the «Reservados».
    pub async fn reserve(&self, cases: &[&Case]) {
        let ids: Vec<&str> = cases.iter().map(|c| c.id.as_str()).collect();
        self.post(
            &format!("{CASES}/group"),
            json!({ "ids": ids, "group": "reserved" }),
        )
        .await
        .ok(200);
    }

    /// A model of the list that answers like `behavior`.
    pub async fn model(&self, behavior: &str) -> String {
        let list = self.get("/api/v1/admin/lab/models").await;
        let id = list.ok(200)["models"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        stub::behaves(&id, behavior);
        id
    }

    /// `n` different models of the list, each answering like its behavior.
    pub async fn models(&self, behaviors: &[&str]) -> Vec<String> {
        let list = self.get("/api/v1/admin/lab/models").await;
        let ids: Vec<String> = list.ok(200)["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_string())
            .take(behaviors.len())
            .collect();
        assert_eq!(ids.len(), behaviors.len(), "the list is too short");
        for (id, behavior) in ids.iter().zip(behaviors) {
            stub::behaves(id, behavior);
        }
        ids
    }

    /// A test of several models over the reserved cases; its id.
    pub async fn start_many(&self, models: &[String]) -> String {
        let body = json!({ "models": models, "group": "reserved", "maxCostCents": 500 });
        let out = self.post(TESTS, body).await;
        out.ok(201)["id"].as_str().unwrap().to_string()
    }

    /// Runs what is waiting of the company's tests now, without waiting for its time.
    pub async fn due_now(&self) {
        for sql in [
            "UPDATE lab_trials SET not_before = now() \
             WHERE tenant_id = $1 AND state = 'pending'",
            "UPDATE jobs SET run_at = now() \
             WHERE tenant_id = $1 AND queue = 'lab.tests' AND state = 'pending'",
        ] {
            sqlx::query(sql)
                .bind(self.id)
                .execute(&self.pool)
                .await
                .unwrap();
        }
    }

    /// Waits until the count of `sql` (bound to the company) is `n`.
    pub async fn until(&self, sql: &str, n: i64) {
        for _ in 0..300 {
            if self.count(sql).await == n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("{} and not {n}: {sql}", self.count(sql).await);
    }

    pub async fn create(&self, model: &str, group: &str, max_cents: i32) -> Res {
        let body = json!({ "model": model, "group": group, "maxCostCents": max_cents });
        self.post(TESTS, body).await
    }

    /// A test over the reserved cases that may cost up to US$ 5; its id.
    pub async fn start(&self, model: &str) -> String {
        let out = self.create(model, "reserved", 500).await;
        out.ok(201)["id"].as_str().unwrap().to_string()
    }

    pub async fn test(&self, id: &str) -> Value {
        self.get(&format!("{TESTS}/{id}")).await.ok(200).clone()
    }

    /// The detail of the test once it ended.
    pub async fn ended(&self, id: &str) -> Value {
        for _ in 0..1800 {
            let detail = self.test(id).await;
            if detail["summary"]["status"] != "running" {
                return detail;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("the test never ended: {}", self.test(id).await);
    }

    pub async fn trials_of(&self, test: &str, case: &Case) -> Value {
        let path = format!("{TESTS}/{test}/cases/{}", case.id);
        self.get(&path).await.ok(200).clone()
    }

    /// `(cost, cost known, app, model)` of the tests of the company, by model.
    pub async fn ledger(&self) -> Vec<(i64, bool, String, String)> {
        sqlx::query_as(
            "SELECT cost_micro_usd, cost_known, spend_app, model FROM ai_usage_ledger \
             WHERE source = 'lab_test' AND tenant_id = $1 ORDER BY model, created_at",
        )
        .bind(self.id)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    pub async fn count(&self, sql: &str) -> i64 {
        sqlx::query_scalar(sql)
            .bind(self.id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

/// Calls of `model` about the file of the case.
pub fn calls(case: &Case, model: &str) -> usize {
    stub::requests_for(&case.file)
        .iter()
        .filter(|r| r["model"] == model)
        .count()
}

/// Waits until the stand-in received `n` calls about the case.
pub async fn asked(case: &Case, n: usize) {
    for _ in 0..300 {
        if stub::requests_for(&case.file).len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("only {} calls", stub::requests_for(&case.file).len());
}
