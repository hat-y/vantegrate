//! Object storage against a real S3-compatible service (T37, ADR-0001 D43): the compose MinIO
//! (`docker compose up -d minio minio-init`). Configured through the same variables the server
//! reads: `STORAGE_S3_ENDPOINT`, `STORAGE_S3_BUCKET`, `STORAGE_S3_ACCESS_KEY_ID`,
//! `STORAGE_S3_SECRET_ACCESS_KEY` (+ optional `STORAGE_S3_REGION`, `STORAGE_S3_PATH_STYLE`).
//!
//! Run: `scripts/contracts/run-rust.sh` (starts MinIO, sets the variables, requires the suite) or
//! `STORAGE_S3_ENDPOINT=... cargo test -p vantegrate-integration-tests --test object_storage -- --ignored`.
//! Without `STORAGE_S3_ENDPOINT` the tests print a skip message and pass, unless
//! `STORAGE_TESTS_REQUIRED=1` (the runner sets it), which turns a missing service into a failure.

use std::time::Duration;

use uuid::Uuid;
use vantegrate_core_storage::{
    ObjectKey, ObjectStore, S3Store, Scope, Storage, StorageConfig, StorageError, UploadPolicy,
};

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 1, 2, 3, 4];
const POLICY: UploadPolicy<'static> = UploadPolicy {
    max_bytes: 1024,
    allowed_content_types: &["image/png", "image/jpeg"],
};

fn env_lookup(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

fn config() -> Option<StorageConfig> {
    match StorageConfig::from_lookup(&env_lookup).expect("valid STORAGE_S3_* variables") {
        Some(c) => Some(c),
        None => {
            assert!(
                std::env::var("STORAGE_TESTS_REQUIRED").as_deref() != Ok("1"),
                "STORAGE_TESTS_REQUIRED=1 but the STORAGE_S3_* variables are not set"
            );
            eprintln!(
                "SKIP object_storage: STORAGE_S3_* not set (is `docker compose up -d minio minio-init` running?)"
            );
            None
        }
    }
}

fn scope(module: &'static str) -> Scope {
    Scope::new(Uuid::now_v7(), module).unwrap()
}

/// A store whose endpoint refuses connections: anything that answers without `Upstream` never
/// reached the network.
fn unreachable_store() -> S3Store {
    let lookup = |name: &str| {
        match name {
            "STORAGE_S3_ENDPOINT" => Some("http://127.0.0.1:1"),
            "STORAGE_S3_BUCKET" => Some("nowhere"),
            "STORAGE_S3_ACCESS_KEY_ID" => Some("k"),
            "STORAGE_S3_SECRET_ACCESS_KEY" => Some("s"),
            "STORAGE_S3_PATH_STYLE" => Some("true"),
            "STORAGE_TIMEOUT_MS" => Some("2000"),
            _ => None,
        }
        .map(str::to_owned)
    };
    S3Store::new(&StorageConfig::from_lookup(&lookup).unwrap().unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn put_then_get_roundtrips_bytes_and_content_type_under_the_tenant_prefix() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let scope = scope("media");
    let up = store
        .put(&scope, &POLICY, "Image/PNG; foo=bar", PNG)
        .await
        .unwrap();
    assert_eq!(up.content_type, "image/png");
    assert_eq!(up.size_bytes, PNG.len());
    assert_eq!(up.sha256.len(), 64);
    assert!(
        up.object_key
            .to_string()
            .starts_with(&format!("{}/media/", scope.tenant_id())),
        "{}",
        up.object_key
    );
    assert_eq!(up.object_key.object_id().get_version_num(), 7);
    let got = store.get(&scope, &up.object_key).await.unwrap();
    assert_eq!(got.bytes, PNG);
    assert_eq!(got.content_type.as_deref(), Some("image/png"));
    store.delete(&scope, &up.object_key).await.unwrap();
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn oversize_and_disallowed_uploads_are_rejected_before_any_request() {
    // Unreachable endpoint: only a pre-upload check can answer with these errors.
    let store = unreachable_store();
    let scope = scope("media");
    let small = UploadPolicy {
        max_bytes: PNG.len() - 1,
        ..POLICY
    };
    assert_eq!(
        store
            .put(&scope, &small, "image/png", PNG)
            .await
            .unwrap_err(),
        StorageError::TooLarge {
            limit: PNG.len() - 1
        }
    );
    for bad in ["text/html", "image/gif", "nonsense", "image/png\r\nX: 1"] {
        assert_eq!(
            store.put(&scope, &POLICY, bad, PNG).await.unwrap_err(),
            StorageError::ContentTypeNotAllowed,
            "{bad:?}"
        );
    }
    // A valid upload to a dead provider is a 502 STORAGE_ERROR that leaks no endpoint.
    let err = store
        .put(&scope, &POLICY, "image/png", PNG)
        .await
        .unwrap_err();
    assert!(matches!(err, StorageError::Upstream(_)), "{err:?}");
    assert_eq!((err.http_status(), err.code()), (502, "STORAGE_ERROR"));
    assert!(!err.to_string().contains("127.0.0.1"), "{err}");
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn boundary_size_is_accepted_and_the_ceiling_caps_policy_and_reads() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let scope = scope("media");
    let exact = UploadPolicy {
        max_bytes: PNG.len(),
        ..POLICY
    };
    let up = store.put(&scope, &exact, "image/png", PNG).await.unwrap();
    // A reader with a lower ceiling refuses the answer instead of buffering it.
    let mut low = cfg.clone();
    low.max_object_bytes = PNG.len() - 1;
    let capped = S3Store::new(&low).unwrap();
    assert!(matches!(
        capped.get(&scope, &up.object_key).await.unwrap_err(),
        StorageError::Upstream(_)
    ));
    let big = UploadPolicy {
        max_bytes: usize::MAX,
        ..POLICY
    };
    assert_eq!(
        capped
            .put(&scope, &big, "image/png", PNG)
            .await
            .unwrap_err(),
        StorageError::TooLarge {
            limit: PNG.len() - 1
        }
    );
    store.delete(&scope, &up.object_key).await.unwrap();
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn delete_removes_the_object_and_is_idempotent() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let scope = scope("media");
    let up = store.put(&scope, &POLICY, "image/jpeg", PNG).await.unwrap();
    store.delete(&scope, &up.object_key).await.unwrap();
    assert_eq!(
        store.get(&scope, &up.object_key).await.unwrap_err(),
        StorageError::NotFound
    );
    store.delete(&scope, &up.object_key).await.unwrap();
    let never = ObjectKey::generate(&scope);
    assert_eq!(
        store.get(&scope, &never).await.unwrap_err(),
        StorageError::NotFound
    );
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn presigned_get_url_is_fetchable_then_expires() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let scope = scope("media");
    let up = store.put(&scope, &POLICY, "image/png", PNG).await.unwrap();
    let http = reqwest::Client::new();
    let url = store
        .presign_get(&scope, &up.object_key, Duration::from_secs(60))
        .unwrap();
    let ok = http.get(&url).send().await.unwrap();
    assert_eq!(ok.status(), 200);
    assert_eq!(ok.headers()["content-type"], "image/png");
    assert_eq!(ok.bytes().await.unwrap().as_ref(), PNG);

    let short = store
        .presign_get(&scope, &up.object_key, Duration::from_secs(1))
        .unwrap();
    assert_eq!(http.get(&short).send().await.unwrap().status(), 200);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(
        http.get(&short).send().await.unwrap().status(),
        403,
        "expired"
    );

    // An unsigned URL for the same object is refused.
    let bare = url.split('?').next().unwrap();
    assert_eq!(http.get(bare).send().await.unwrap().status(), 403);
    store.delete(&scope, &up.object_key).await.unwrap();
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn presign_expiry_must_be_between_one_second_and_seven_days() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let scope = scope("media");
    let target = ObjectKey::generate(&scope);
    for bad in [
        Duration::ZERO,
        Duration::from_millis(999),
        Duration::from_secs(604_801),
    ] {
        assert_eq!(
            store.presign_get(&scope, &target, bad).unwrap_err(),
            StorageError::InvalidExpiry,
            "{bad:?}"
        );
    }
    for good in [Duration::from_secs(1), Duration::from_secs(604_800)] {
        store.presign_get(&scope, &target, good).unwrap();
    }
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn keys_stay_under_the_tenant_and_another_tenant_cannot_use_them() {
    let Some(cfg) = config() else { return };
    let store = S3Store::new(&cfg).unwrap();
    let (a, b) = (scope("media"), scope("media"));
    let mut stored = Vec::new();
    for _ in 0..3 {
        let up = store.put(&a, &POLICY, "image/png", PNG).await.unwrap();
        let text = up.object_key.to_string();
        assert!(
            text.starts_with(&format!("{}/media/", a.tenant_id())),
            "{text}"
        );
        assert_eq!(
            text.split('/').count(),
            3,
            "no caller path segments: {text}"
        );
        stored.push(up.object_key);
    }
    let mut unique = stored.clone();
    unique.sort_by_key(|k| k.object_id());
    unique.dedup();
    assert_eq!(unique.len(), 3, "every upload gets its own key");
    // Tenant B (same module) and another module of tenant A are both refused, whatever the call.
    let other_module = Scope::new(a.tenant_id(), "arconte").unwrap();
    for foreign in [&b, &other_module] {
        let target = &stored[0];
        assert_eq!(
            store.get(foreign, target).await.unwrap_err(),
            StorageError::InvalidKey
        );
        assert_eq!(
            store.delete(foreign, target).await.unwrap_err(),
            StorageError::InvalidKey
        );
        assert_eq!(
            store
                .presign_get(foreign, target, Duration::from_secs(5))
                .unwrap_err(),
            StorageError::InvalidKey
        );
    }
    assert_eq!(
        store.get(&a, &stored[0]).await.unwrap().bytes,
        PNG,
        "still intact"
    );
    for k in &stored {
        store.delete(&a, k).await.unwrap();
    }
}

#[tokio::test]
#[ignore = "requires STORAGE_S3_* (compose MinIO)"]
async fn not_configured_storage_answers_503_for_every_operation() {
    let storage = Storage::new(None).unwrap();
    assert!(!storage.is_configured());
    let scope = scope("media");
    let target = ObjectKey::generate(&scope);
    let errors = [
        storage
            .put(&scope, &POLICY, "image/png", PNG)
            .await
            .unwrap_err(),
        storage.get(&scope, &target).await.unwrap_err(),
        storage.delete(&scope, &target).await.unwrap_err(),
        storage
            .presign_get(&scope, &target, Duration::from_secs(5))
            .unwrap_err(),
    ];
    for e in errors {
        assert_eq!(e, StorageError::NotConfigured);
        assert_eq!((e.http_status(), e.code()), (503, "STORAGE_NOT_CONFIGURED"));
    }
}
