//! The AI spend and the monthly caps (T26): `GET /api/v1/admin/ai-usage` and
//! `PUT`/`DELETE /api/v1/admin/ai-usage/caps/{scope}` over HTTP (`TENANCY_BASE_URL`) with
//! superuser SQL (`TENANCY_ADMIN_DATABASE_URL`) for fixtures. Every test builds its own tenants,
//! so figures are exact. What each cap stops is tested in the suite of the call it stops.

mod caps;
mod figures;

use chrono::{DateTime, Duration, Utc};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use vantegrate_core_store::vantios::month_start;

pub const USAGE: &str = "/api/v1/admin/ai-usage";
pub const SETTINGS: &str = "/api/v1/admin/vantios/settings";
pub const VANTIOS_USAGE: &str = "/api/v1/admin/vantios/usage";
pub const ALL_MODULES: [&str; 3] = ["vantios", "arconte", "sellium-chat"];

pub fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

/// Noon UTC of the first day of this Buenos Aires month: always inside the month.
pub fn first_day() -> DateTime<Utc> {
    month_start(Utc::now()) + Duration::hours(12)
}

pub fn cap_path(scope: &str) -> String {
    format!("{USAGE}/caps/{scope}")
}

pub fn cap(cents: i64, warn_at: u8, on_limit: &str) -> Value {
    json!({ "capCents": cents, "warnAtPercent": warn_at, "onLimit": on_limit })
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

    pub fn status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    pub fn refused(&self, status: u16, code: &str) {
        self.status(status);
        assert_eq!(self.body["code"], code, "{}", self.body);
    }

    pub fn pointers(&self) -> Vec<String> {
        self.body["errors"]
            .as_array()
            .map(|errors| {
                errors
                    .iter()
                    .filter_map(|e| e["pointer"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }
}

pub struct Tenant {
    pub host: String,
    pub pool: PgPool,
    pub id: Uuid,
}

pub struct Person {
    pub id: Uuid,
    pub token: String,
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
        let (id, slug) = (Uuid::now_v7(), key("au"));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'ai usage fixture')")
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

    /// A user (the fixture admin's password hash) holding exactly `grants`, each `setup:manage`
    /// or `tool.<name>:execute`.
    pub async fn user(&self, grants: &[&str]) -> Person {
        let (user, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
             SELECT $1, $2, $3, password_hash, 'Usage', true FROM users \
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
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Usage')",
        )
        .bind(set)
        .bind(self.id)
        .bind(key("set-"))
        .execute(&self.pool)
        .await
        .unwrap();
        for grant in grants {
            let insert = if let Some(tool) = grant
                .strip_prefix("tool.")
                .and_then(|g| g.strip_suffix(":execute"))
            {
                sqlx::query(
                    "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, \
                     resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'tool', $4, 1024)",
                )
                .bind(Uuid::now_v7())
                .bind(self.id)
                .bind(set)
                .bind(tool)
            } else {
                assert_eq!(*grant, "setup:manage");
                sqlx::query(
                    "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, \
                     resource_type, resource_key, actions_mask) \
                     SELECT $1, $2, $3, resource_type, resource_key, actions_mask \
                     FROM permission_set_grants WHERE resource_type = 'setup' \
                     AND tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') LIMIT 1",
                )
                .bind(Uuid::now_v7())
                .bind(self.id)
                .bind(set)
            };
            insert.execute(&self.pool).await.unwrap();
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
        Person { id: user, token }
    }

    pub async fn manager(&self) -> Person {
        self.user(&["setup:manage"]).await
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

    pub async fn get(&self, who: &Person, path: &str) -> Res {
        self.call(Method::GET, path, Some(&who.token), None).await
    }

    pub async fn put(&self, who: &Person, path: &str, body: Value) -> Res {
        self.call(Method::PUT, path, Some(&who.token), Some(body))
            .await
    }

    pub async fn delete(&self, who: &Person, path: &str) -> Res {
        self.call(Method::DELETE, path, Some(&who.token), None)
            .await
    }

    /// One ledger row of the tenant; `cost` `None` is a cost nobody reported.
    pub async fn spend(&self, app: Option<&str>, source: &str, cost: Option<i64>) {
        self.spend_at(app, source, cost, first_day()).await;
    }

    pub async fn spend_at(
        &self,
        app: Option<&str>,
        source: &str,
        cost: Option<i64>,
        at: DateTime<Utc>,
    ) {
        sqlx::query(
            "INSERT INTO ai_usage_ledger (id, tenant_id, spend_app, source, model, cost_micro_usd, \
             cost_known, created_at) VALUES ($1, $2, $3, $4, 'test/model', $5, $6, $7)",
        )
        .bind(Uuid::now_v7())
        .bind(self.id)
        .bind(app)
        .bind(source)
        .bind(cost.unwrap_or(0))
        .bind(cost.is_some())
        .bind(at)
        .execute(&self.pool)
        .await
        .unwrap();
    }

    /// A row from before the `app` column: its app is the label of the run's context.
    pub async fn old_run_spend(&self, user: Uuid, label: &str, cost: i64) {
        let (thread, run) = (Uuid::now_v7(), Uuid::now_v7());
        sqlx::query("INSERT INTO ai_threads (id, tenant_id, user_id) VALUES ($1, $2, $3)")
            .bind(thread)
            .bind(self.id)
            .bind(user)
            .execute(&self.pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO ai_run_contexts (run_id, tenant_id, thread_id, app_label, core_version) \
             VALUES ($1, $2, $3, $4, 'test')",
        )
        .bind(run)
        .bind(self.id)
        .bind(thread)
        .bind(label)
        .execute(&self.pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO ai_usage_ledger (id, tenant_id, user_id, run_id, source, model, \
             cost_micro_usd, created_at) VALUES ($1, $2, $3, $4, 'chat_web', 'test/model', $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(self.id)
        .bind(user)
        .bind(run)
        .bind(cost)
        .bind(first_day())
        .execute(&self.pool)
        .await
        .unwrap();
    }

    /// `(action, target key, before, after)` of every audit row, oldest first.
    pub async fn audit(&self) -> Vec<(String, String, Option<Value>, Option<Value>)> {
        sqlx::query_as(
            "SELECT action, target_key, before, after FROM setup_audit_trail \
             WHERE tenant_id = $1 ORDER BY created_at, id",
        )
        .bind(self.id)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    /// `(app, cents, warn at, on limit)` of every stored app cap.
    pub async fn app_caps(&self) -> Vec<(String, i32, i16, String)> {
        sqlx::query_as(
            "SELECT app, cap_cents, warn_at_percent, on_limit FROM ai_app_caps \
             WHERE tenant_id = $1 ORDER BY app",
        )
        .bind(self.id)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    /// `(cents, warn at, policy)` of the saved general settings, `None` when never saved.
    pub async fn general_row(&self) -> Option<(Option<i64>, i32, String)> {
        sqlx::query_as(
            "SELECT monthly_budget_cents, alert_threshold_pct, cap_policy \
             FROM ai_tenant_settings WHERE tenant_id = $1",
        )
        .bind(self.id)
        .fetch_optional(&self.pool)
        .await
        .unwrap()
    }
}
