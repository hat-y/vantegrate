//! Photo of a person (setup-vantegrate-look T14, S13, S19f): the own one under `/api/v1/me/photo`,
//! another person's under `/api/v1/admin/users/{id}/photo` (`setup:manage` AND
//! `tool.user-photos:execute`), served to signed-in people of the same tenant, stripped of
//! metadata, and named by `photoUrl` in me, the people list and the console operators.

use super::*;

const ME_PHOTO: &str = "/api/v1/me/photo";

/// A 1x1 JPEG with an EXIF block (orientation 6 and a location text), a comment and trailing bytes
/// after the end of the image.
fn jpeg(tag: u8) -> Vec<u8> {
    let segment = |marker: u8, body: &[u8]| {
        let mut out = vec![0xFF, marker];
        out.extend_from_slice(&u16::try_from(body.len() + 2).unwrap().to_be_bytes());
        out.extend_from_slice(body);
        out
    };
    let mut exif =
        b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    exif.extend_from_slice(b"GPS-SECRET-LOCATION");
    let mut out = vec![0xFF, 0xD8];
    out.extend(segment(0xE1, &exif));
    out.extend(segment(0xFE, b"COMMENT-SECRET"));
    out.extend(segment(0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
    out.extend(segment(0xDA, &[1, 1, 0, 0, 63, 0]));
    out.extend_from_slice(&[tag, 0xFF, 0x00, 0x22, 0xFF, 0xD9]);
    out.extend_from_slice(b"TRAILING-SECRET");
    out
}

struct Served {
    status: StatusCode,
    headers: reqwest::header::HeaderMap,
    bytes: Vec<u8>,
}

async fn get_bytes(host: &str, path: &str, token: Option<&str>, etag: Option<&str>) -> Served {
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = reqwest::Client::new().get(url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(e) = etag {
        b = b.header("if-none-match", e);
    }
    let res = b.send().await.unwrap();
    Served {
        status: res.status(),
        headers: res.headers().clone(),
        bytes: res.bytes().await.unwrap().to_vec(),
    }
}

/// `PUT` a multipart form with one part `field` that declares `declared` as its type.
async fn put(
    host: &str,
    path: &str,
    token: Option<&str>,
    field: &str,
    declared: &str,
    data: &[u8],
) -> Res {
    let mut body = format!(
        "--BOUND\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"p\"\r\n\
         Content-Type: {declared}\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(b"\r\n--BOUND--\r\n");
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = reqwest::Client::new()
        .put(url)
        .header("host", host)
        .header("content-type", "multipart/form-data; boundary=BOUND")
        .body(body);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    let res = b.send().await.unwrap();
    let status = res.status();
    let content_type = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        body,
    }
}

fn has(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle)
}

impl Fx {
    async fn photo_person(&self, admin: bool) -> Person {
        let (id, email) = self.insert_user().await;
        if admin {
            self.make_admin(id, "NULL").await;
        }
        let res = self.login_raw(&email).await;
        res.assert_status(200);
        Person {
            id,
            email,
            access: res.body["accessToken"].as_str().unwrap().to_string(),
            refresh: res.body["refreshToken"].as_str().unwrap().to_string(),
        }
    }

    /// A set of its own with `grants` (`(type, resource, mask)`) assigned to `user`.
    async fn give(&self, user: Uuid, grants: &[(&str, &str, i32)]) {
        let set = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'P')",
        )
        .bind(set)
        .bind(self.tid)
        .bind(key("ps"))
        .execute(&self.pool)
        .await
        .unwrap();
        for (kind, resource, mask) in grants {
            sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)")
                .bind(Uuid::now_v7()).bind(self.tid).bind(set).bind(*kind).bind(*resource).bind(*mask)
                .execute(&self.pool).await.unwrap();
        }
        sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)")
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(set)
            .execute(&self.pool).await.unwrap();
    }

    async fn me_photo(&self, token: &str) -> Value {
        let res = call(
            Method::GET,
            &self.host,
            "/api/v1/auth/me",
            Some(token),
            None,
        )
        .await;
        res.assert_status(200);
        let user = res.body["user"].as_object().unwrap();
        assert!(user.contains_key("photoUrl"), "{}", res.body);
        user["photoUrl"].clone()
    }

    async fn stored_photos(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM user_photos WHERE tenant_id = $1")
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// `(actor, action, target)` of the photo audit rows, oldest first.
    async fn photo_audit(&self) -> Vec<(Uuid, String, String)> {
        sqlx::query_as(
            "SELECT actor_id, action, target_key FROM setup_audit_trail WHERE tenant_id = $1 \
             AND section = 'users' AND action LIKE 'photo_%' ORDER BY created_at, id",
        )
        .bind(self.tid)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_sets_replaces_and_removes_their_own_photo_without_any_grant() {
    let fx = Fx::new().await;
    let me = fx.photo_person(false).await;
    let t = me.access.as_str();
    assert_eq!(fx.me_photo(t).await, Value::Null);
    let own = format!("/api/v1/users/{}/photo", me.id);
    assert_eq!(
        get_bytes(&fx.host, &own, Some(t), None).await.status,
        404,
        "no photo yet"
    );

    // Accepted by its content, whatever it declares.
    let res = put(&fx.host, ME_PHOTO, Some(t), "file", "text/plain", &jpeg(1)).await;
    res.assert_status(200);
    let first = res.body["photoUrl"].as_str().unwrap().to_string();
    assert!(first.starts_with(&format!("{own}?v=")), "{first}");
    assert_eq!(fx.me_photo(t).await, first.as_str());

    let served = get_bytes(&fx.host, &first, Some(t), None).await;
    assert_eq!(served.status, 200);
    assert_eq!(served.headers["content-type"], "image/jpeg");
    assert_eq!(served.headers["x-content-type-options"], "nosniff");
    assert_eq!(
        served.headers["cache-control"],
        "private, max-age=31536000, immutable"
    );
    let etag = served.headers["etag"].to_str().unwrap().to_string();
    for secret in [b"GPS-SECRET".as_slice(), b"COMMENT-SECRET", b"TRAILING"] {
        assert!(!has(&served.bytes, secret), "metadata left");
    }
    // The orientation stays, or phone photos would lie on their side.
    assert!(has(&served.bytes, b"Exif\0\0MM\0\x2a"), "orientation");
    assert!(served.bytes.ends_with(&[1, 0xFF, 0x00, 0x22, 0xFF, 0xD9]));
    let again = get_bytes(&fx.host, &first, Some(t), Some(&etag)).await;
    assert_eq!(again.status, 304);
    // Without the current version the answer is revalidated every time.
    let plain = get_bytes(&fx.host, &own, Some(t), None).await;
    assert_eq!(plain.headers["cache-control"], "private, no-cache");
    assert_eq!(get_bytes(&fx.host, &own, None, None).await.status, 401);

    let res = put(&fx.host, ME_PHOTO, Some(t), "file", "image/jpeg", &jpeg(2)).await;
    res.assert_status(200);
    let second = res.body["photoUrl"].as_str().unwrap().to_string();
    assert_ne!(second, first, "a change is seen at once");
    let served = get_bytes(&fx.host, &second, Some(t), Some(&etag)).await;
    assert_eq!(served.status, 200);
    assert_eq!(fx.stored_photos().await, 1);

    for _ in 0..2 {
        let res = call(Method::DELETE, &fx.host, ME_PHOTO, Some(t), None).await;
        res.assert_status(200);
        assert_eq!(res.body, json!({ "photoUrl": null }));
    }
    assert_eq!(fx.me_photo(t).await, Value::Null);
    assert_eq!(
        get_bytes(&fx.host, &second, Some(t), None).await.status,
        404
    );
    assert_eq!(fx.stored_photos().await, 0);
    let target = me.id.to_string();
    let row = |action: &str| (me.id, action.to_string(), target.clone());
    assert_eq!(
        fx.photo_audit().await,
        [
            row("photo_change"),
            row("photo_change"),
            row("photo_delete")
        ]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_file_that_is_not_a_photo_is_refused_and_changes_nothing() {
    let fx = Fx::new().await;
    let me = fx.photo_person(false).await;
    let t = me.access.as_str();
    let kept = put(&fx.host, ME_PHOTO, Some(t), "file", "image/jpeg", &jpeg(1)).await;
    kept.assert_status(200);
    let kept = kept.body["photoUrl"].clone();

    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec();
    let gif = b"GIF89a\x20\x00\x10\x00".to_vec();
    let mut huge = jpeg(1);
    huge.resize(5 * 1024 * 1024 + 1, 0);
    let cut = jpeg(1)[..60].to_vec();
    // 4097 px wide: the height and width of the frame header.
    let mut wide = jpeg(1);
    let frame = wide.windows(2).position(|w| w == [0xFF, 0xC0]).unwrap();
    wide[frame + 7..frame + 9].copy_from_slice(&4097u16.to_be_bytes());
    let cases: [(&str, &str, &[u8], u16, &str); 7] = [
        ("file", "image/jpeg", &wide, 400, "VALIDATION_ERROR"),
        (
            "file",
            "image/png",
            &svg,
            415,
            "USER_PHOTO_TYPE_NOT_ALLOWED",
        ),
        (
            "file",
            "image/png",
            &gif,
            415,
            "USER_PHOTO_TYPE_NOT_ALLOWED",
        ),
        ("file", "image/jpeg", &huge, 413, "PAYLOAD_TOO_LARGE"),
        (
            "file",
            "image/jpeg",
            &cut,
            422,
            "MEDIA_DIMENSIONS_UNREADABLE",
        ),
        ("file", "image/jpeg", b"", 400, "VALIDATION_ERROR"),
        ("other", "image/jpeg", &svg, 400, "VALIDATION_ERROR"),
    ];
    for (field, declared, data, status, code) in cases {
        put(&fx.host, ME_PHOTO, Some(t), field, declared, data)
            .await
            .assert_problem(status, code);
    }
    assert_eq!(fx.me_photo(t).await, kept);
    assert_eq!(fx.photo_audit().await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_persons_photo_needs_setup_manage_and_the_photo_grant() {
    let fx = Fx::new().await;
    let manager = fx.photo_person(true).await;
    let holder = fx.photo_person(false).await;
    fx.give(holder.id, &[("tool", "user-photos", 1024)]).await;
    let person = fx.photo_person(false).await;
    let path = format!("/api/v1/admin/users/{}/photo", person.id);

    for token in [&manager.access, &holder.access, &person.access] {
        let res = put(&fx.host, &path, Some(token), "file", "image/jpeg", &jpeg(1)).await;
        res.assert_problem(403, "FORBIDDEN");
        call(Method::DELETE, &fx.host, &path, Some(token), None)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    put(&fx.host, &path, None, "file", "image/jpeg", &jpeg(1))
        .await
        .assert_status(401);
    assert_eq!(fx.stored_photos().await, 0);
    assert!(fx.photo_audit().await.is_empty());

    fx.give(manager.id, &[("tool", "user-photos", 1024)]).await;
    let t = manager.access.as_str();
    let res = put(&fx.host, &path, Some(t), "file", "image/jpeg", &jpeg(1)).await;
    res.assert_status(200);
    let url = res.body["photoUrl"].as_str().unwrap().to_string();
    assert_eq!(fx.me_photo(&person.access).await, url.as_str());
    assert_eq!(get_bytes(&fx.host, &url, Some(t), None).await.status, 200);
    // Anybody of the tenant sees it.
    let seen = get_bytes(&fx.host, &url, Some(&holder.access), None).await;
    assert_eq!(seen.status, 200);

    // The people list names it, and `null` for who has none.
    let users = call(Method::GET, &fx.host, "/api/v1/users", Some(t), None).await;
    users.assert_status(200);
    for user in users.body["users"].as_array().unwrap() {
        let want = if user["id"] == person.id.to_string() {
            json!(url)
        } else {
            Value::Null
        };
        assert_eq!(user.get("photoUrl"), Some(&want), "{user}");
    }

    // A deactivated person keeps it, like their name.
    let off = format!("/api/v1/admin/users/{}/deactivate", person.id);
    call(Method::POST, &fx.host, &off, Some(t), None)
        .await
        .assert_status(200);
    assert_eq!(get_bytes(&fx.host, &url, Some(t), None).await.status, 200);

    let res = call(Method::DELETE, &fx.host, &path, Some(t), None).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "photoUrl": null }));
    assert_eq!(fx.stored_photos().await, 0);
    let target = person.id.to_string();
    let row = |action: &str| (manager.id, action.to_string(), target.clone());
    assert_eq!(
        fx.photo_audit().await,
        [row("photo_change"), row("photo_delete")]
    );
    for bad in ["not-a-uuid", &Uuid::now_v7().to_string()] {
        let path = format!("/api/v1/admin/users/{bad}/photo");
        put(&fx.host, &path, Some(t), "file", "image/jpeg", &jpeg(1))
            .await
            .assert_problem(404, "USER_NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_photo_of_one_tenant_does_not_exist_for_another() {
    let (mine, other) = (Fx::new().await, Fx::new().await);
    let person = mine.photo_person(false).await;
    put(
        &mine.host,
        ME_PHOTO,
        Some(&person.access),
        "file",
        "image/jpeg",
        &jpeg(1),
    )
    .await
    .assert_status(200);
    let stranger = other.photo_person(true).await;
    other
        .give(stranger.id, &[("tool", "user-photos", 1024)])
        .await;
    let served = format!("/api/v1/users/{}/photo", person.id);
    let got = get_bytes(&other.host, &served, Some(&stranger.access), None).await;
    assert_eq!(got.status, 404);
    // Their token is nothing on the other tenant's host.
    let got = get_bytes(&mine.host, &served, Some(&stranger.access), None).await;
    assert_eq!(got.status, 401);
    let admin = format!("/api/v1/admin/users/{}/photo", person.id);
    call(
        Method::DELETE,
        &other.host,
        &admin,
        Some(&stranger.access),
        None,
    )
    .await
    .assert_problem(404, "USER_NOT_FOUND");
    assert_eq!(mine.stored_photos().await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_operators_carry_their_photo() {
    let fx = Fx::new().await;
    sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'sellium-chat')")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    let agent = fx.photo_person(false).await;
    let console: [(&str, &str, i32); 2] = [
        ("tool", "chat-console-read", 1024),
        ("tool", "chat-console-send", 1024),
    ];
    fx.give(agent.id, &console).await;
    let quiet = fx.photo_person(false).await;
    fx.give(quiet.id, &console).await;
    let t = agent.access.as_str();
    let res = put(&fx.host, ME_PHOTO, Some(t), "file", "image/jpeg", &jpeg(1)).await;
    res.assert_status(200);
    let url = res.body["photoUrl"].clone();
    let res = call(Method::GET, &fx.host, "/api/chat/operators", Some(t), None).await;
    res.assert_status(200);
    let operators = res.body["operators"].as_array().unwrap();
    assert_eq!(operators.len(), 2, "{}", res.body);
    for op in operators {
        let want = if op["id"] == agent.id.to_string() {
            url.clone()
        } else {
            Value::Null
        };
        assert_eq!(op.get("photoUrl"), Some(&want), "{op}");
    }
}
