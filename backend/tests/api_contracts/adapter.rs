//! Target adapter: the single place that knows about ADR-0001 differences.
//!
//! * D1 path mapping: `/api/x` (ts) vs `/api/v1/x` (rust); health endpoints
//!   are unversioned at the root on rust.
//! * D2 error envelope: `{statusCode, error, message, code}` (ts) vs RFC 9457
//!   `application/problem+json` with the TS `code` kept as an extension (rust).
//! * D3 IDs: any UUID (ts) vs UUIDv7 (rust).
//! * D5/D6 login identifier: TS logs in with `username`; ADR-0001 says the Rust
//!   login is email + password. The same goes for `register` (D5, D16) and its response.
//! * D16 register: TS requires an admin role and a `roleKey`; Rust gates on the `setup:manage`
//!   capability and `roleKey` is optional. A duplicate identifier is a
//!   409 on Rust (the TS service does not map the unique violation and answers 500). On Rust
//!   `register` is the invitation path (user-onboarding S5): no password in the body (a password is
//!   a 400), the user sets theirs from the emailed link, read from the SMTP sink.
//! * D23 roles (T9b1): TS `PUT /api/roles/:key/parent` validates the path key against the three
//!   seeded roles (an unknown one is a 400 Zod error) and refuses `admin` as a child
//!   (`ADMIN_HAS_NO_PARENT`); Rust answers 404 `ROLE_NOT_FOUND` for an unknown key and has no admin
//!   role. The roles the tests may move are the two non-admin roles of each target's seed.
//!
//! * D24 permission sets (T9b2): rows that name a user (`/api/users`, set assignments) carry
//!   `username` on TS and `email` on Rust; a freshly registered user has the `viewer` role on TS and
//!   no role (`null`) on Rust. Everything else in routes 5-10 and 27-30 is the same on both.
//!
//! Tests call the helpers below and never inspect `Target` themselves.

use base64::Engine;
use reqwest::Method;
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Target {
    Ts,
    Rust,
}

pub struct Adapter {
    target: Target,
    base_url: String,
    client: reqwest::Client,
    username: String,
    password: String,
    /// `Host` header sent on every request when `CONTRACT_TENANT_HOST` is set. The Rust
    /// backend resolves the tenant from the Host subdomain (D5), while the server is
    /// reached by IP; the TS baseline has no tenants and ignores it.
    host: Option<String>,
}

/// One parsed `Set-Cookie` header.
#[derive(Debug)]
pub struct SetCookie {
    pub name: String,
    pub value: String,
    attrs: Vec<String>,
}

impl SetCookie {
    fn parse(raw: &str) -> Self {
        let mut parts = raw.split(';').map(str::trim);
        let (name, value) = parts
            .next()
            .unwrap_or_default()
            .split_once('=')
            .unwrap_or_default();
        Self {
            name: name.to_string(),
            value: value.to_string(),
            attrs: parts.map(str::to_string).collect(),
        }
    }

    /// Decoded cookie value (cookies are URL-encoded by the server).
    pub fn decoded(&self) -> String {
        percent_decode(&self.value)
    }

    pub fn has_flag(&self, flag: &str) -> bool {
        self.attrs.iter().any(|a| a.eq_ignore_ascii_case(flag))
    }

    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attrs.iter().find_map(|a| {
            let (k, v) = a.split_once('=')?;
            k.eq_ignore_ascii_case(key).then_some(v)
        })
    }

    pub fn max_age(&self) -> Option<i64> {
        self.attr("Max-Age")?.parse().ok()
    }

    /// Asserts the flags every auth cookie must carry (ADR-0001 "unchanged on purpose").
    pub fn assert_auth_flags(&self) {
        let n = &self.name;
        assert!(self.has_flag("HttpOnly"), "{n}: missing HttpOnly: {self:?}");
        assert!(self.has_flag("Secure"), "{n}: missing Secure: {self:?}");
        assert_eq!(
            self.attr("SameSite"),
            Some("Lax"),
            "{n}: SameSite: {self:?}"
        );
        assert_eq!(self.attr("Path"), Some("/"), "{n}: Path: {self:?}");
    }
}

/// `%XX` with two ASCII hex digits decodes; anything else (`%4`, `%+4`, `%4é`) stays literal (T17:
/// no slicing inside a multibyte character, no sign accepted by `from_str_radix`).
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let hex = |b: Option<&u8>| b.and_then(|b| (*b as char).to_digit(16));
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let (Some(hi), Some(lo)) = (hex(bytes.get(i + 1)), hex(bytes.get(i + 2)))
        {
            out.push((hi * 16 + lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub struct Response {
    pub status: u16,
    pub content_type: String,
    pub set_cookies: Vec<SetCookie>,
    /// Parsed JSON body, `Value::Null` when the body is empty or not JSON.
    pub body: Value,
}

impl Response {
    pub fn cookie(&self, name: &str) -> Option<&SetCookie> {
        self.set_cookies.iter().find(|c| c.name == name)
    }
}

/// Request options. `path` is a *logical* path, always written as the TS path
/// (`/api/auth/login`); the adapter maps it to the target.
#[derive(Default)]
pub struct Req<'a> {
    pub json: Option<Value>,
    pub cookies: Vec<(&'a str, &'a str)>,
    pub bearer: Option<&'a str>,
}

impl Adapter {
    pub fn from_env() -> Self {
        let target = match std::env::var("CONTRACT_TARGET").as_deref() {
            Ok("ts") | Err(_) => Target::Ts,
            Ok("rust") => Target::Rust,
            Ok(other) => panic!("CONTRACT_TARGET must be 'ts' or 'rust', got '{other}'"),
        };
        let base_url = std::env::var("CONTRACT_BASE_URL")
            .expect("CONTRACT_BASE_URL is required (e.g. http://127.0.0.1:3001)");
        let username = std::env::var("CONTRACT_USERNAME").expect("CONTRACT_USERNAME is required");
        let password = std::env::var("CONTRACT_PASSWORD").expect("CONTRACT_PASSWORD is required");
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(30))
            // Cookies are handled explicitly: the server marks them Secure, so a
            // cookie jar would drop them over plain http.
            .build()
            .expect("http client");
        Self {
            target,
            base_url: base_url.trim_end_matches('/').to_string(),
            client,
            username,
            password,
            host: std::env::var("CONTRACT_TENANT_HOST")
                .ok()
                .filter(|h| !h.is_empty()),
        }
    }

    /// D1: map a logical TS path to the target path.
    pub fn path(&self, logical: &str) -> String {
        match self.target {
            Target::Ts => logical.to_string(),
            Target::Rust => match logical {
                "/api/health" | "/api/livez" | "/api/readyz" => {
                    logical.trim_start_matches("/api").to_string()
                }
                _ => format!("/api/v1{}", logical.trim_start_matches("/api")),
            },
        }
    }

    /// A cursor page sorted by a field that is not indexed: TS refuses it, Rust sorts it (D31).
    pub fn assert_unindexed_cursor_sort(&self, res: &Response) {
        match self.target {
            Target::Ts => self.assert_error(res, 422, "CURSOR_UNSTABLE_SORT"),
            Target::Rust => assert_eq!(res.status, 200, "{}", res.body),
        }
    }

    pub async fn send(&self, method: Method, logical: &str, req: Req<'_>) -> Response {
        let url = format!("{}{}", self.base_url, self.path(logical));
        let mut b = self.client.request(method.clone(), &url);
        if let Some(h) = &self.host {
            b = b.header("host", h);
        }
        if let Some(j) = &req.json {
            b = b.json(j);
        }
        if !req.cookies.is_empty() {
            let header = req
                .cookies
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; ");
            b = b.header("cookie", header);
        }
        if let Some(t) = req.bearer {
            b = b.bearer_auth(t);
        }
        let res = b
            .send()
            .await
            .unwrap_or_else(|e| panic!("{method} {url}: {e}"));
        let status = res.status().as_u16();
        let content_type = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string();
        let set_cookies = res
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(SetCookie::parse)
            .collect();
        let bytes = res.bytes().await.expect("response body");
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            set_cookies,
            body,
        }
    }

    pub async fn get(&self, logical: &str) -> Response {
        self.send(Method::GET, logical, Req::default()).await
    }

    /// Body for `POST /api/auth/login` with the configured contract user (D5/D6).
    pub fn login_body(&self, password: &str) -> Value {
        match self.target {
            Target::Ts => json!({ "username": self.username, "password": password }),
            Target::Rust => json!({ "email": self.username, "password": password }),
        }
    }

    /// Login body for any identifier (the contract user, or one created through `register`).
    pub fn login_body_for(&self, identifier: &str, password: &str) -> Value {
        match self.target {
            Target::Ts => json!({ "username": identifier, "password": password }),
            Target::Rust => json!({ "email": identifier, "password": password }),
        }
    }

    /// A fresh, never used login identifier (a username on TS, an email on Rust).
    pub fn unique_identifier(&self, prefix: &str) -> String {
        let id = uuid::Uuid::now_v7().simple();
        match self.target {
            Target::Ts => format!("{prefix}-{id}"),
            Target::Rust => format!("{prefix}-{id}@example.test"),
        }
    }

    /// Body for `POST /api/auth/register` with a role that exists on the target. TS needs a
    /// `roleKey` (the seeded `viewer`); on Rust it is optional (a role node is only a position in the
    /// visibility tree, ADR-0002) and the shared body omits it (D16).
    ///
    /// Rust creates users through the invitation path (user-onboarding S5): the body carries no
    /// password, the person sets theirs from the emailed link ([`Self::activate`]).
    pub fn register_body(&self, identifier: &str, password: &str, display_name: &str) -> Value {
        match self.target {
            Target::Ts => {
                let mut body = self.login_body_for(identifier, password);
                body["displayName"] = json!(display_name);
                body["roleKey"] = json!("viewer");
                body
            }
            Target::Rust => json!({ "email": identifier, "displayName": display_name }),
        }
    }

    /// A body whose password is not acceptable: too short on TS; on Rust any password at all is
    /// refused (nobody types a password for another user). Both answer 400 `VALIDATION_ERROR`.
    pub fn register_body_unacceptable_password(&self, identifier: &str) -> Value {
        let mut body = self.register_body(identifier, "short", "Short");
        body["password"] = json!("short");
        body
    }

    /// Makes a just-registered user able to log in with `password`: nothing to do on TS (the
    /// register body carried it); on Rust the invitation mail is read from the SMTP sink and its
    /// link redeemed.
    pub async fn activate(&self, identifier: &str, password: &str) {
        if self.target == Target::Rust {
            let host = self.host.as_deref().expect("CONTRACT_TENANT_HOST on Rust");
            crate::onboarding::redeem_latest(&self.base_url, host, identifier, password).await;
        }
    }

    /// Like [`Self::register_body`] but naming a role that does not exist anywhere.
    pub fn register_body_unknown_role(&self, identifier: &str, password: &str) -> Value {
        let mut body = self.register_body(identifier, password, "Unknown Role");
        body["roleKey"] = json!("no-such-role");
        body
    }

    /// The identifier member of a `register` response (`username` on TS, `email` on Rust) must
    /// echo what was sent; the response also carries `id`, `displayName` and `roleKey`.
    pub fn assert_registered(&self, body: &Value, identifier: &str, display_name: &str) {
        self.assert_id(body["id"].as_str().expect("id"));
        assert_eq!(body["displayName"], display_name, "{body}");
        match self.target {
            Target::Ts => {
                assert_eq!(body["username"], identifier, "{body}");
                assert_eq!(body["roleKey"], "viewer", "{body}");
            }
            Target::Rust => {
                assert_eq!(body["email"], identifier, "{body}");
                assert!(body.get("username").is_none(), "{body}");
                assert!(
                    body["roleKey"].is_null(),
                    "roleKey is null when none was sent: {body}"
                );
            }
        }
        assert!(body.get("password").is_none() && body.get("passwordHash").is_none());
    }

    /// Registering an identifier that already exists. Rust: 409 `CONFLICT`. TS: the unique
    /// violation is not mapped and surfaces as a server error, so only "not a success" is
    /// asserted there (D16).
    pub fn assert_duplicate_identifier(&self, res: &Response) {
        match self.target {
            Target::Ts => assert!(res.status >= 400, "duplicate must fail: {}", res.body),
            Target::Rust => self.assert_error(res, 409, "CONFLICT"),
        }
    }

    /// Two seeded roles that may be moved around (neither is the admin): `(upper, lower)`.
    pub fn movable_roles(&self) -> (&'static str, &'static str) {
        match self.target {
            Target::Ts => ("operator", "viewer"),
            Target::Rust => ("sales_manager", "sales_agent"),
        }
    }

    /// `PUT /api/roles/<unknown>/parent` (D23): TS rejects the key in its Zod path schema (400
    /// `VALIDATION_ERROR`), Rust answers 404 `ROLE_NOT_FOUND`.
    pub fn assert_unknown_role_in_path(&self, res: &Response) {
        match self.target {
            Target::Ts => self.assert_error(res, 400, "VALIDATION_ERROR"),
            Target::Rust => self.assert_error(res, 404, "ROLE_NOT_FOUND"),
        }
    }

    /// The member naming a user in `/api/users` and permission-set assignment rows (D24).
    pub fn identifier_member(&self) -> &'static str {
        match self.target {
            Target::Ts => "username",
            Target::Rust => "email",
        }
    }

    /// One row of `GET /api/users` for a user created through `register` (D24).
    pub fn assert_listed_user(&self, row: &Value, identifier: &str, display_name: &str) {
        self.assert_id(row["id"].as_str().expect("id"));
        assert_eq!(row[self.identifier_member()], identifier, "{row}");
        assert_eq!(row["displayName"], display_name, "{row}");
        assert_eq!(row["isActive"], true, "{row}");
        assert!(row["createdAt"].as_str().is_some_and(|d| d.contains('T')));
        match self.target {
            Target::Ts => assert_eq!(row["roleKey"], "viewer", "{row}"),
            Target::Rust => assert!(
                row["roleKey"].is_null() && row["roleLabel"].is_null(),
                "{row}"
            ),
        }
    }

    pub fn password(&self) -> &str {
        &self.password
    }

    /// S17 / ADR-0001 D5: assert the `user` object of `GET /api/auth/me` for the contract
    /// user. TS identifies the user by `username` and always has a role (its `role_key` is a
    /// non-empty string); Rust uses `email`, and `role_key` is the role node, which is optional
    /// (null for a user without one: ADR-0002), while `permissions` are the effective capabilities
    /// (sorted `resource:action` strings; any content, it depends on the user).
    pub fn assert_me_user(&self, user: &Value) {
        assert!(
            user["displayName"].as_str().is_some_and(|r| !r.is_empty()),
            "displayName: {user}"
        );
        let perms: Vec<&str> = user["permissions"]
            .as_array()
            .expect("permissions array")
            .iter()
            .map(|p| p.as_str().expect("string"))
            .collect();
        let mut sorted = perms.clone();
        sorted.sort_unstable();
        assert_eq!(perms, sorted, "permissions are sorted");
        match self.target {
            Target::Ts => {
                assert_eq!(user["username"], self.username, "{user}");
                assert!(
                    user["role_key"].as_str().is_some_and(|r| !r.is_empty()),
                    "role_key: {user}"
                );
            }
            Target::Rust => {
                assert_eq!(user["email"], self.username, "{user}");
                assert!(user.get("username").is_none(), "{user}");
                // role_key is the user's role node (record visibility; null without one) and
                // permissions the effective capabilities, never derived from the role (D13).
                assert!(
                    user["role_key"].is_null()
                        || user["role_key"].as_str().is_some_and(|r| !r.is_empty()),
                    "role_key is a non-empty string or null: {user}"
                );
            }
        }
    }

    /// D27: the body of `POST /api/muting-permission-sets`. TS names the group by KEY in
    /// `permissionSetGroupId`; Rust uses `permissionSetGroupKey` (the id name would suggest a UUID).
    pub fn muting_body(&self, key: &str, group_key: &str, mutes: &[&str]) -> Value {
        let group_member = match self.target {
            Target::Ts => "permissionSetGroupId",
            Target::Rust => "permissionSetGroupKey",
        };
        let mut body = json!({ "key": key, "label": "Contract muting", "mutes": mutes });
        body[group_member] = json!(group_key);
        body
    }

    /// T10b (D29): the token that works on the records of `object` (the JSON the create route
    /// answered). TS: the admin role may, so the admin token itself. Rust: capabilities come only
    /// from permission sets (S21), so a fresh user gets a set with the four record actions on the
    /// object's `permissionResource` (the fixture admin is left untouched: other suites count its
    /// permissions).
    pub async fn records_actor(&self, admin_token: &str, object: &Value) -> String {
        if self.target == Target::Ts {
            return admin_token.to_string();
        }
        let call = |method: Method, path: String, body: Value, bearer: Option<String>| async move {
            let req = Req {
                json: Some(body),
                bearer: bearer.as_deref(),
                ..Req::default()
            };
            self.send(method, &path, req).await
        };
        let identifier = self.unique_identifier("rec");
        let password = "Records-Pass-1!";
        let body = self.register_body(&identifier, password, "Records actor");
        let admin = Some(admin_token.to_string());
        let registered = call(
            Method::POST,
            "/api/auth/register".into(),
            body,
            admin.clone(),
        )
        .await;
        assert_eq!(registered.status, 201, "{}", registered.body);
        self.activate(&identifier, password).await;
        let body = self.login_body_for(&identifier, password);
        let login = call(Method::POST, "/api/auth/login".into(), body, None).await;
        assert_eq!(login.status, 200, "{}", login.body);
        let actor = login.body["accessToken"]
            .as_str()
            .expect("accessToken")
            .to_string();

        let resource = object["permissionResource"]
            .as_str()
            .expect("permissionResource");
        let key = format!("rec-{}", &uuid::Uuid::now_v7().simple().to_string()[12..]);
        let mut grants: Vec<String> = ["read", "create", "edit", "delete"]
            .iter()
            .map(|action| format!("{resource}:{action}"))
            .collect();
        // Field-level security is fail-closed (T10d1, S28, D32): the actor also needs read +
        // edit on every field the object has now (the admin field list is not FLS-filtered).
        let id = object["id"].as_str().expect("object id");
        let path = format!("/api/admin/custom-objects/objects/{id}/fields");
        let fields = call(Method::GET, path, json!({}), admin.clone()).await;
        assert_eq!(fields.status, 200, "{}", fields.body);
        for field in fields.body["items"].as_array().expect("items") {
            let name = field["apiName"].as_str().expect("apiName");
            let key = name.strip_suffix("__c").unwrap_or(name);
            grants.push(format!("{resource}.{key}:read"));
            grants.push(format!("{resource}.{key}:edit"));
        }
        let body = json!({ "key": key, "label": "Records access", "grants": grants });
        let set = call(
            Method::POST,
            "/api/permission-sets".into(),
            body,
            admin.clone(),
        )
        .await;
        assert_eq!(set.status, 201, "{}", set.body);
        let path = format!(
            "/api/users/{}/permission-sets/{key}",
            self.jwt_subject(&actor)
        );
        let assigned = call(Method::POST, path, json!({}), admin).await;
        assert_eq!(assigned.status, 201, "{}", assigned.body);
        actor
    }

    /// Sharing rule body (T9d, ADR-0001 D30). TS criteria are a flat `{field: value}` map and its
    /// `role` target is a role id; Rust criteria are `[{field, op: "eq", value}]` and a role
    /// target is a role key, so the shared tests only use user targets.
    pub fn rule_body(&self, name: &str, field: &str, value: &str, user_id: &str) -> Value {
        let criteria = match self.target {
            Target::Ts => json!({ field: value }),
            Target::Rust => json!([{ "field": field, "op": "eq", "value": value }]),
        };
        json!({ "name": name, "criteria": criteria, "sharedWithType": "user",
                "sharedWithId": user_id, "accessLevel": "read" })
    }

    /// The discovery schema of a custom object (fields `Name__c` and `Note__c`). `admin`: the
    /// caller holds `setup:manage`, which gets read + edit on every new field by default (T10d1,
    /// S29), so both fields are listed on both targets. Otherwise the caller has NO field grants:
    /// TS is fail-open and lists both, Rust is fail-closed (D32) and lists none.
    pub fn assert_schema_fields(&self, fields: &Value, names: &[String], admin: bool) {
        let all = admin || self.target == Target::Ts;
        let listed: Vec<&str> = if all {
            vec!["Name__c", "Note__c"]
        } else {
            vec![]
        };
        assert_eq!(fields["total"], listed.len() as i64, "{fields}");
        for name in &listed {
            assert!(names.contains(&name.to_string()), "{name}: {fields}");
        }
        assert_eq!(names.len(), listed.len(), "{fields}");
    }

    /// `GET /objects/:apiName/schema` by a caller WITHOUT `read` on the object. TS answers any
    /// session (200, `check` runs on the body); Rust requires the object capability like the
    /// record routes (403 `FORBIDDEN`, T26, D32).
    pub fn assert_schema_without_object_read(&self, res: &Response, check: impl FnOnce(&Value)) {
        match self.target {
            Target::Ts => {
                assert_eq!(res.status, 200, "{}", res.body);
                check(&res.body);
            }
            Target::Rust => self.assert_error(res, 403, "FORBIDDEN"),
        }
    }

    /// The schema of an INACTIVE object for a caller without `read` on it: TS says 404
    /// `OBJECT_INACTIVE`; Rust checks the capability first (403 `FORBIDDEN`), so a caller without
    /// access cannot tell an inactive object from an active one (T28, D34).
    pub fn assert_inactive_schema_without_object_read(&self, res: &Response) {
        match self.target {
            Target::Ts => self.assert_error(res, 404, "OBJECT_INACTIVE"),
            Target::Rust => self.assert_error(res, 403, "FORBIDDEN"),
        }
    }

    /// Sharing a record with a user that does not exist. TS inserts without checking and the
    /// foreign-key failure is an unmapped 500 (its `UNKNOWN_TARGET` exists only for rules);
    /// Rust answers 400 `UNKNOWN_TARGET` (D30).
    pub fn assert_unknown_share_target(&self, res: &Response) {
        match self.target {
            Target::Ts => assert_eq!(res.status, 500, "{}", res.body),
            Target::Rust => self.assert_error(res, 400, "UNKNOWN_TARGET"),
        }
    }

    /// `GET /sharing-rules/:id` of a rule that does not exist. TS answers 200 with an error body
    /// (`{statusCode: 404, ...}`); Rust answers a real 404 `RULE_NOT_FOUND` (D30).
    pub fn assert_rule_missing(&self, res: &Response) {
        match self.target {
            Target::Ts => {
                assert_eq!(res.status, 200, "{}", res.body);
                assert_eq!(res.body["statusCode"], 404, "{}", res.body);
            }
            Target::Rust => self.assert_error(res, 404, "RULE_NOT_FOUND"),
        }
    }

    /// D2: assert an error response has `status` and the stable `code`, and
    /// (rust only) that it is a well-formed RFC 9457 problem document.
    pub fn assert_error(&self, res: &Response, status: u16, code: &str) {
        // Rust: the media type first, so a non-JSON answer says what it was (T17).
        if self.target == Target::Rust {
            assert!(
                res.content_type.starts_with("application/problem+json"),
                "content-type {:?} (status {}); body: {}",
                res.content_type,
                res.status,
                res.body
            );
        }
        assert_eq!(res.status, status, "status; body: {}", res.body);
        assert_eq!(res.body["code"], code, "error code; body: {}", res.body);
        assert!(res.body["message"].is_string() || res.body["detail"].is_string());
        match self.target {
            Target::Ts => {
                assert_eq!(
                    res.body["statusCode"], status,
                    "statusCode; body: {}",
                    res.body
                );
                assert!(
                    res.body["error"].is_string(),
                    "error name; body: {}",
                    res.body
                );
            }
            Target::Rust => {
                for k in ["type", "title", "detail", "instance", "traceId"] {
                    assert!(
                        res.body[k].as_str().is_some_and(|v| !v.is_empty()),
                        "problem.{k}; body: {}",
                        res.body
                    );
                }
                assert_eq!(
                    res.body["status"], status,
                    "problem.status; body: {}",
                    res.body
                );
                let errors = res.body["errors"].as_array();
                assert!(errors.is_some(), "problem.errors; body: {}", res.body);
                for e in errors.into_iter().flatten() {
                    assert!(
                        e["pointer"].is_string() && e["detail"].is_string(),
                        "problem.errors[] needs pointer and detail; body: {}",
                        res.body
                    );
                }
            }
        }
    }

    /// D3: assert `id` is an ID of the target's format (UUID; UUIDv7 on rust).
    pub fn assert_id(&self, id: &str) {
        let b = id.as_bytes();
        let shape_ok = b.len() == 36
            && [8, 13, 18, 23].iter().all(|&i| b[i] == b'-')
            && b.iter()
                .enumerate()
                .all(|(i, c)| [8, 13, 18, 23].contains(&i) || c.is_ascii_hexdigit());
        assert!(shape_ok, "not a UUID: {id}");
        assert!(
            matches!(b[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B'),
            "bad UUID variant: {id}"
        );
        if self.target == Target::Rust {
            assert_eq!(b[14], b'7', "not a UUIDv7: {id}");
        }
    }

    /// The `sub` claim of a JWT access token (the user ID).
    pub fn jwt_subject(&self, jwt: &str) -> String {
        let payload = jwt.split('.').nth(1).expect("JWT has 3 segments");
        let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload)
            .expect("JWT payload is base64url");
        let claims: Value = serde_json::from_slice(&raw).expect("JWT payload is JSON");
        claims["sub"].as_str().expect("JWT sub").to_string()
    }
}

#[cfg(test)]
mod percent_decode_tests {
    use super::percent_decode;

    #[test]
    fn only_two_hex_digits_decode() {
        for (raw, want) in [
            ("a%20b", "a b"),
            ("%41", "A"),
            ("%4", "%4"),
            ("%", "%"),
            ("%+4", "%+4"),
            ("%4é", "%4é"),
            ("%zz", "%zz"),
            ("%e2%82%ac", "€"),
        ] {
            assert_eq!(percent_decode(raw), want, "{raw}");
        }
    }
}
