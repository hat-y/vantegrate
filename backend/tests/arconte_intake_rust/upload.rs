//! The upload intake: per-file acceptance, limits, capability and tenant isolation.

use super::*;

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
const MAX: usize = 4 * 1024 * 1024;

fn png_of(len: usize) -> Vec<u8> {
    let mut v = PNG.to_vec();
    v.resize(len, 7);
    v
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn each_file_is_accepted_or_rejected_on_its_own_with_a_spanish_reason() {
    stub::ensure();
    // A model that takes longer than the server's timeout keeps the documents in `processing`
    // while this test looks at them.
    configure(&["slow/hold"], "ctrl/agree", json!({})).await;
    let t = admin(ACME).await;
    let me = sub(&t);
    let good_pdf = pdf(&token("upload-pdf-"));
    let good_png = png_of(2000);
    let exactly_4mb = png_of(MAX);
    let too_big = png_of(MAX + 1);
    let res = upload(
        ACME,
        &t,
        &[
            ("uno.pdf", &good_pdf),
            ("foto.heic", b"\0\0\0\x18ftypheic"),
            ("dos.png", &good_png),
            ("enorme.png", &too_big),
            ("vacio.jpg", b""),
            ("justo.png", &exactly_4mb),
            ("trampa.pdf", b"<html>no soy un pdf</html>"),
        ],
    )
    .await
    .ok(200);
    let files = res["files"].as_array().unwrap();
    assert_eq!(files.len(), 7, "{res}");
    let names: Vec<&str> = files
        .iter()
        .map(|f| f["fileName"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "uno.pdf",
            "foto.heic",
            "dos.png",
            "enorme.png",
            "vacio.jpg",
            "justo.png",
            "trampa.pdf"
        ]
    );
    let accepted: Vec<bool> = files
        .iter()
        .map(|f| f["accepted"].as_bool().unwrap())
        .collect();
    assert_eq!(
        accepted,
        [true, false, true, false, false, true, false],
        "{res}"
    );

    let rejected = |i: usize| {
        (
            files[i]["code"].as_str().unwrap(),
            files[i]["reason"].as_str().unwrap(),
        )
    };
    assert_eq!(
        rejected(1),
        (
            "ARCONTE_FILE_TYPE_NOT_SUPPORTED",
            "Formato no soportado: .heic. Arconte lee PDF, PNG, JPG y WEBP."
        )
    );
    assert_eq!(
        rejected(3),
        (
            "ARCONTE_FILE_TOO_LARGE",
            "El archivo pesa más de 4 MB (4,1 MB). Subilo con menor resolución."
        )
    );
    assert_eq!(
        rejected(4),
        ("ARCONTE_FILE_EMPTY", "El archivo está vacío.")
    );
    assert_eq!(
        rejected(6).0,
        "ARCONTE_FILE_TYPE_NOT_SUPPORTED",
        "the bytes decide, not the name"
    );
    for i in [0, 2, 5] {
        assert!(files[i]["code"].is_null() && files[i]["reason"].is_null());
        assert!(files[i]["documentId"].is_string());
    }
    for i in [1, 3, 4, 6] {
        assert!(files[i]["documentId"].is_null());
    }

    // The accepted ones are `processing` documents of this tenant with the file's metadata, and
    // the bytes are in the bucket under the tenant.
    let pool = sql().await;
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&pool)
        .await
        .unwrap();
    for (i, name, size, content_type) in [
        (0, "uno.pdf", good_pdf.len(), "application/pdf"),
        (2, "dos.png", good_png.len(), "image/png"),
        (5, "justo.png", MAX, "image/png"),
    ] {
        let id: Uuid = files[i]["documentId"].as_str().unwrap().parse().unwrap();
        let row: (String, String, String, String, i64, Uuid, String, bool) = sqlx::query_as(
            "SELECT status, source, file_name, content_type, file_size, created_by, storage_key, \
               EXISTS (SELECT 1 FROM stored_objects o WHERE o.object_key = d.storage_key \
                       AND o.module_key = 'arconte' AND o.size_bytes = d.file_size) \
             FROM arconte_documents d WHERE id = $1 AND tenant_id = $2",
        )
        .bind(id)
        .bind(tenant)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.0, "processing", "{name}");
        assert_eq!(row.1, "upload");
        assert_eq!((row.2.as_str(), row.3.as_str()), (name, content_type));
        assert_eq!(row.4 as usize, size);
        assert_eq!(row.5, me);
        assert!(
            row.6.starts_with(&format!("{tenant}/arconte/")),
            "{}",
            row.6
        );
        assert!(row.7, "a stored_objects row records the file");
        let queued: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload->>'documentId' = $1",
        )
        .bind(id.to_string())
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(queued, 1, "{name}: one reading job");
    }
    // Rejected files leave no document behind.
    let by_name: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM arconte_documents WHERE tenant_id = $1 \
         AND file_name IN ('foto.heic', 'enorme.png', 'vacio.jpg', 'trampa.pdf')",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(by_name, 0);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_bad_request_is_a_400_and_a_listing_is_unchanged() {
    stub::ensure();
    let t = admin(ACME).await;
    let before = get(ACME, &format!("{API}/documents"), &t).await.ok(200)["total"].clone();
    let not_multipart = send(
        Method::POST,
        ACME,
        &format!("{API}/documents/upload"),
        Some(&t),
        Some("application/json"),
        Some(b"{}".to_vec()),
    )
    .await;
    let body = not_multipart.problem(400, "VALIDATION_ERROR");
    assert_eq!(body["errors"][0]["pointer"], "/files");
    // A form with only a text field has no file.
    let text_only = b"--ArcBoundary\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhola\r\n--ArcBoundary--\r\n";
    let res = send(
        Method::POST,
        ACME,
        &format!("{API}/documents/upload"),
        Some(&t),
        Some("multipart/form-data; boundary=ArcBoundary"),
        Some(text_only.to_vec()),
    )
    .await;
    let body = res.problem(400, "VALIDATION_ERROR");
    assert_eq!(body["errors"][0]["detail"], "Adjuntá al menos un archivo.");
    let after = get(ACME, &format!("{API}/documents"), &t).await.ok(200)["total"].clone();
    assert_eq!(before, after);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn uploading_needs_the_edit_capability() {
    stub::ensure();
    configure(&["slow/hold"], "ctrl/agree", json!({})).await;
    let file = pdf(&token("cap-"));
    // No session.
    let res = upload(ACME, "", &[("a.pdf", &file)]).await;
    assert_eq!(res.status.as_u16(), 401);
    // Read-only users are refused before anything is stored.
    let reader = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    let res = upload(ACME, &reader, &[("a.pdf", &file)]).await;
    res.problem(403, "FORBIDDEN");
    let pool = sql().await;
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM arconte_documents WHERE created_by = $1")
            .bind(sub(&reader))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored, 0);
    // The edit capability opens it; the document belongs to its creator.
    let editor = user_with(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents:edit",
        ],
    )
    .await;
    let res = upload(ACME, &editor, &[("a.pdf", &file)]).await.ok(200);
    assert_eq!(res["files"][0]["accepted"], true, "{res}");
    let id = res["files"][0]["documentId"].as_str().unwrap();
    let doc = get(ACME, &doc_path(id), &editor).await.ok(200);
    assert_eq!(doc["createdBy"], sub(&editor).to_string());
    assert_eq!(doc["source"], "upload");
    assert_eq!(doc["fileName"], "a.pdf");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_upload_belongs_to_its_tenant_only() {
    stub::ensure();
    configure(&["slow/hold"], "ctrl/agree", json!({})).await;
    let (acme_token, id, _) = upload_one(&token("iso-")).await;
    let globex_token = admin(GLOBEX).await;
    get(GLOBEX, &doc_path(&id), &globex_token)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND");
    let list = get(GLOBEX, &format!("{API}/documents"), &globex_token)
        .await
        .ok(200);
    assert!(
        list["documents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|d| d["id"] != id.as_str()),
        "{list}"
    );
    post_reprocess_is_404(GLOBEX, &globex_token, &id).await;
    // The owner still sees it, and its file lives under the owner's tenant prefix.
    get(ACME, &doc_path(&id), &acme_token).await.ok(200);
    let (key, tenant): (String, Uuid) =
        sqlx::query_as("SELECT storage_key, tenant_id FROM arconte_documents WHERE id = $1")
            .bind(id.parse::<Uuid>().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert!(key.starts_with(&format!("{tenant}/arconte/")));
    let globex: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'globex'")
        .fetch_one(&sql().await)
        .await
        .unwrap();
    assert_ne!(tenant, globex);
    reset_settings().await;
}

async fn post_reprocess_is_404(host: &str, token: &str, id: &str) {
    raw(
        Method::POST,
        host,
        &format!("{}/reprocess", doc_path(id)),
        Some(token),
        None,
    )
    .await
    .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_stored_original_is_served_with_the_read_gate_and_per_tenant() {
    stub::ensure();
    configure(&["slow/hold"], "ctrl/agree", json!({})).await;
    let (t, id, bytes) = upload_one(&token("file-")).await;
    let path = format!("{}/file", doc_path(&id));
    let res = get(ACME, &path, &t).await;
    assert_eq!(res.status.as_u16(), 200);
    assert_eq!(res.header("content-type"), "application/pdf");
    assert_eq!(res.header("content-disposition"), "inline");
    assert_eq!(res.bytes, bytes);
    // Without a session, without the read capability, from another tenant, and for an unknown id.
    assert_eq!(get(ACME, &path, "").await.status.as_u16(), 401);
    let no_read = user_with(ACME, &["app.arconte:visible"]).await;
    get(ACME, &path, &no_read).await.problem(403, "FORBIDDEN");
    let globex = admin(GLOBEX).await;
    get(GLOBEX, &path, &globex)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND");
    let unknown = format!("{API}/documents/{}/file", Uuid::now_v7());
    get(ACME, &unknown, &t)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND");
    reset_settings().await;
}
