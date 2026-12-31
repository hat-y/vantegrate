//! The laboratory of agents (laboratorio L1): `GET /api/v1/admin/lab/agents` over HTTP
//! (`TENANCY_BASE_URL`) with superuser SQL (`TENANCY_ADMIN_DATABASE_URL`) for fixtures. Every test
//! builds its own tenants.

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

mod cases;
mod fiscal_code;
mod reach;
mod settings;

const AGENTS: &str = "/api/v1/admin/lab/agents";
const LAB: &str = "agent-lab";
const RUN: &str = "agent-lab-run";
const SET: &str = "agent-lab-settings";
const PUBLISH: &str = "agent-lab-publish";

pub fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub struct Res {
    pub status: StatusCode,
    pub body: Value,
}

impl Res {
    pub fn ok(&self) -> &Value {
        assert_eq!(self.status.as_u16(), 200, "{}", self.body);
        &self.body
    }

    pub fn refused(&self, status: u16, code: &str) {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        assert_eq!(self.body["code"], code, "{}", self.body);
    }
}

/// A tenant of its own with the given licences.
pub struct Tenant {
    pub host: String,
    pub pool: PgPool,
    pub id: Uuid,
}

fn key(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[16..])
}

impl Tenant {
    pub async fn new(modules: &[&str]) -> Tenant {
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
            .await
            .unwrap();
        let (id, slug) = (Uuid::now_v7(), key("lab"));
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
        Tenant {
            host: format!("{slug}.localhost"),
            pool,
            id,
        }
    }

    /// A user (the fixture admin's password hash) holding exactly the `tools`:
    /// `(user id, access token)`.
    pub async fn user(&self, tools: &[&str]) -> (Uuid, String) {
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
        for tool in tools {
            sqlx::query(
                "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
                 resource_key, actions_mask) VALUES ($1, $2, $3, 'tool', $4, 1024)",
            )
            .bind(Uuid::now_v7())
            .bind(self.id)
            .bind(set)
            .bind(tool)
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
        let token = res.ok()["accessToken"].as_str().unwrap().to_string();
        (user, token)
    }

    /// [`Self::user`] that also administers the company (`setup:manage`).
    pub async fn manager(&self, tools: &[&str]) -> (Uuid, String) {
        let user = self.user(tools).await;
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
             resource_key, actions_mask) \
             SELECT $1, tenant_id, permission_set_id, 'setup', 'setup', 512 \
             FROM user_permission_sets WHERE user_id = $2",
        )
        .bind(Uuid::now_v7())
        .bind(user.0)
        .execute(&self.pool)
        .await
        .unwrap();
        user
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Res {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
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

    pub async fn get(&self, token: &str, path: &str) -> Res {
        self.call(Method::GET, path, Some(token), None).await
    }
}

/// `(agent, model)`; a model used only inside one app is `<app>: <model>`.
fn agents(body: &Value) -> Vec<(&str, String)> {
    let list = |v: &Value| v.as_array().unwrap().clone();
    body.as_array()
        .unwrap()
        .iter()
        .flat_map(|a| {
            list(&a["models"]).into_iter().map(|m| {
                let model = m["model"].as_str().unwrap();
                let shown = match m["app"].as_str() {
                    Some(app) => format!("{app}: {model}"),
                    None => model.to_string(),
                };
                (a["key"].as_str().unwrap(), shown)
            })
        })
        .collect()
}

fn shown<const N: usize>(rows: [(&'static str, &str); N]) -> Vec<(&'static str, String)> {
    rows.map(|(key, model)| (key, model.to_string())).to_vec()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_laboratory_needs_its_own_grant() {
    let t = Tenant::new(&["vantios", "arconte", "sellium-chat"]).await;
    let (_, without) = t
        .user(&["vantios", "vantios-models", "vantios-usage"])
        .await;
    t.get(&without, AGENTS).await.refused(403, "FORBIDDEN");
    let (_, with) = t.user(&[LAB]).await;
    t.get(&with, AGENTS).await.ok();
    let nobody = t.call(Method::GET, AGENTS, None, None).await;
    assert_eq!(nobody.status.as_u16(), 401, "{}", nobody.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn it_lists_the_agents_of_the_contracted_modules_with_the_model_in_use() {
    let all = Tenant::new(&["vantios", "arconte", "sellium-chat"]).await;
    let (_, token) = all.user(&[LAB]).await;
    assert_eq!(
        agents(all.get(&token, AGENTS).await.ok()),
        shown([
            ("vantios", "openai/gpt-6-luna"),
            ("arconte-reading", "google/gemini-3.1-flash-lite"),
            ("chat-summary", "stub/summary-model"),
        ])
    );

    let arconte = Tenant::new(&["arconte"]).await;
    let (_, token) = arconte.user(&[LAB]).await;
    assert_eq!(
        agents(arconte.get(&token, AGENTS).await.ok()),
        shown([("arconte-reading", "google/gemini-3.1-flash-lite")])
    );
    let none = Tenant::new(&[]).await;
    let (_, token) = none.user(&[LAB]).await;
    assert_eq!(none.get(&token, AGENTS).await.ok(), &json!([]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_model_chosen_by_one_company_shows_only_there() {
    let (a, b) = (
        Tenant::new(&["vantios", "arconte"]).await,
        Tenant::new(&["vantios", "arconte"]).await,
    );
    sqlx::query(
        "INSERT INTO arconte_settings (tenant_id, reading_models) \
         VALUES ($1, ARRAY['vendor/own', 'vendor/second'])",
    )
    .bind(a.id)
    .execute(&a.pool)
    .await
    .unwrap();
    let (_, of_a) = a.user(&[LAB]).await;
    let (_, of_b) = b.user(&[LAB]).await;
    assert_eq!(
        agents(a.get(&of_a, AGENTS).await.ok())[1],
        ("arconte-reading", "vendor/own".to_string())
    );
    assert_eq!(
        agents(b.get(&of_b, AGENTS).await.ok())[1],
        (
            "arconte-reading",
            "google/gemini-3.1-flash-lite".to_string()
        )
    );
    // The host decides the company: a token of A is no use on B.
    b.get(&of_a, AGENTS).await.refused(401, "UNAUTHORIZED");
}

async fn vantios_in(t: &Tenant, by: Uuid, app: &str, model: &str) {
    sqlx::query(
        "INSERT INTO ai_app_models (tenant_id, app, standard_model, light_model, updated_by) \
         VALUES ($1, $2, $3, 'vendor/light', $4)",
    )
    .bind(t.id)
    .bind(app)
    .bind(model)
    .bind(by)
    .execute(&t.pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn vantios_shows_the_model_it_answers_with_in_each_app() {
    let both = Tenant::new(&["vantios", "arconte", "sellium-chat"]).await;
    let (by, token) = both.user(&[LAB]).await;
    vantios_in(&both, by, "arconte", "vendor/own").await;
    assert_eq!(
        agents(both.get(&token, AGENTS).await.ok())[..2],
        shown([
            ("vantios", "arconte: vendor/own"),
            ("vantios", "sellium: openai/gpt-6-luna"),
        ])
    );
    vantios_in(&both, by, "sellium", "vendor/own").await;
    assert_eq!(
        agents(both.get(&token, AGENTS).await.ok())[0],
        ("vantios", "vendor/own".to_string())
    );

    // Only one app contracted: it is the one VantiOS answers with everywhere.
    let one = Tenant::new(&["vantios", "arconte"]).await;
    let (by, token) = one.user(&[LAB]).await;
    vantios_in(&one, by, "arconte", "vendor/own").await;
    assert_eq!(
        agents(one.get(&token, AGENTS).await.ok())[0],
        ("vantios", "vendor/own".to_string())
    );
}
