//! The figures of the Setup summaries (T15): `GET /api/v1/sellium/chat-month`, the cost per
//! conversation of `/api/v1/admin/vantios/usage` and the month by day of
//! `/api/v1/admin/vantios/conversations?por_dia=true`, over HTTP (`TENANCY_BASE_URL`) with
//! superuser SQL (`TENANCY_ADMIN_DATABASE_URL`) for fixtures. Every test builds its own tenants,
//! so counts are exact. Instants are stored around the current Buenos Aires month, never `now()`
//! minus something, so no test depends on today's day of the month.

#[path = "plans.rs"]
mod plans;
mod sellium;
mod vantios;

use chrono::{DateTime, Duration, Utc};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use vantegrate_core_store::vantios::{month_start, next_month_start};

pub const CHAT_MONTH: &str = "/api/v1/sellium/chat-month";
pub const USAGE: &str = "/api/v1/admin/vantios/usage";
pub const CONVERSATIONS: &str = "/api/v1/admin/vantios/conversations?por_dia=true&por_pagina=1";

pub fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

/// First instant of this Buenos Aires month.
pub fn start() -> DateTime<Utc> {
    month_start(Utc::now())
}

/// First instant of the next one.
pub fn end() -> DateTime<Utc> {
    next_month_start(Utc::now())
}

/// Noon (Buenos Aires) of day `day` of this month.
pub fn noon(day: i64) -> DateTime<Utc> {
    start() + Duration::days(day - 1) + Duration::hours(12)
}

pub fn secs(n: i64) -> Duration {
    Duration::seconds(n)
}

/// `YYYY-MM-DD` of day `day` of this month.
pub fn date(day: i64) -> String {
    noon(day).format("%Y-%m-%d").to_string()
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
        let (id, slug) = (Uuid::now_v7(), key("sf"));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'figures fixture')")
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
             SELECT $1, $2, $3, password_hash, 'Figures', true FROM users \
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
        sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Figures')")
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

    async fn call(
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

    pub async fn anonymous(&self, path: &str) -> Res {
        self.call(Method::GET, path, None, None).await
    }
}
