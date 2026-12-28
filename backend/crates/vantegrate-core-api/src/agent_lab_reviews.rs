//! Laboratorio → Casos, «Por revisar» (L7a, S44-S46): `/api/v1/admin/lab/cases/reviews`. A file is
//! uploaded, `lab_reading` reads it once in the background, and a person confirms it, which is
//! when it becomes a case.
//!
//! Gate: `tool.agent-lab:execute` and the Arconte module; uploading and reading again also ask
//! `tool.agent-lab-run:execute`. Every write takes the company's lock of the cases and reads the
//! grants again.

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, StorageError, UploadPolicy};
use vantegrate_core_store::lab_cases::NewLabCase;
use vantegrate_core_store::lab_reviews::{LabReviewRow, NewLabReview};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::stored_objects::NewStoredObject;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::agent_lab::{
    LabCaseActionDto, LabCaseFieldDto, LabCaseIdsRequest, LabNoReadingReason,
    LabReviewConfirmRequest, LabReviewConfirmResponse, LabReviewDetailDto, LabReviewDto,
    LabReviewListDto, LabReviewState, LabReviewUploadRequest, MAX_LAB_CASES,
};
use vantegrate_core_types::arconte::PROCESS_BODY_LIMIT;
use vantegrate_core_types::arconte_documents::{
    ArconteDocumentLine, ArconteReadField, UPLOAD_CONTENT_TYPES, UPLOAD_MAX_BYTES,
};
use vantegrate_core_types::modules::ARCONTE;

use crate::agent_lab_cases::{
    Values, add_case, case_data, case_ids, checked, checked_lines, done, duplicate, ensure_room,
    finish, format_tax_ids, full, gate, names, refuse, run_gate, running, stored, writing,
};
use crate::app::AppState;
use crate::arconte::{iso, reading_available};
use crate::arconte_intake::{clean_name, delete_quietly, judge};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

/// Its size is raised in `hardening`.
pub(crate) const PATH: &str = "/api/v1/admin/lab/cases/reviews";

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/cases/reviews",
            get(list)
                .post(upload)
                .layer(DefaultBodyLimit::max(PROCESS_BODY_LIMIT)),
        )
        .route("/cases/reviews/delete", post(delete))
        .route("/cases/reviews/restore", post(restore))
        .route("/cases/reviews/{id}", get(read))
        .route("/cases/reviews/{id}/file", get(file))
        .route("/cases/reviews/{id}/read", post(read_again))
        .route("/cases/reviews/{id}/confirm", post(confirm))
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::NOT_FOUND,
        "El caso por revisar no existe.",
    )
}

fn confirmed() -> ApiError {
    ApiError::conflict(
        code::LAB_REVIEW_DONE,
        "Este caso ya fue revisado y guardado.",
    )
}

/// `(being read, to review)`. Puts the reader back in the queue when its job died.
pub(crate) async fn waiting(tx: &mut TenantTx) -> Result<(i32, i32), ApiError> {
    crate::lab_reading::ensure_job(tx)
        .await
        .map_err(|e| internal(&e))?;
    let (reading, to_review) = tx.lab_review_counts().await.map_err(|e| internal(&e))?;
    let n = |n: i64| i32::try_from(n).unwrap_or(i32::MAX);
    Ok((n(reading), n(to_review)))
}

/// The one among the waiting ones, or the deleted ones with `deleted`.
async fn find(tx: &mut TenantTx, id: &str, deleted: bool) -> Result<LabReviewRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| not_found())?;
    let row = tx
        .lab_reviews_by_id(&[id])
        .await
        .map_err(|e| internal(&e))?
        .pop()
        .ok_or_else(not_found)?;
    if row.case_id.is_some() {
        return Err(confirmed());
    }
    if row.deleted_at.is_some() != deleted {
        return Err(not_found());
    }
    Ok(row)
}

fn is_reading(row: &LabReviewRow) -> bool {
    matches!(row.state.as_str(), "pending" | "running")
}

/// What the model read; empty without a reading.
fn reading_of(
    row: &LabReviewRow,
) -> Result<(Vec<ArconteReadField>, Vec<ArconteDocumentLine>), ApiError> {
    match (&row.read_fields, &row.read_lines) {
        (Some(fields), Some(lines)) => Ok((stored(fields)?, stored(lines)?)),
        _ => Ok((Vec::new(), Vec::new())),
    }
}

fn summary(row: &LabReviewRow) -> Result<LabReviewDto, ApiError> {
    let (fields, _) = reading_of(row)?;
    let v = |name: &str| {
        fields
            .iter()
            .find(|f| f.field == name)
            .map(|f| f.value.clone())
    };
    Ok(LabReviewDto {
        id: row.id.to_string(),
        file_name: row.file_name.clone(),
        state: if is_reading(row) {
            LabReviewState::Reading
        } else {
            LabReviewState::ToReview
        },
        no_reading: row
            .no_reading
            .as_deref()
            .map(|why| {
                serde_json::from_value::<LabNoReadingReason>(json!(why))
                    .map_err(|e| ApiError::internal(&e))
            })
            .transpose()?,
        supplier_name: v("supplierName"),
        document_number: v("documentNumber"),
        total_amount: v("totalAmount"),
        created_at: iso(row.created_at),
        deleted_at: row.deleted_at.map(iso),
    })
}

fn detail(row: &LabReviewRow) -> Result<LabReviewDetailDto, ApiError> {
    let (read, lines) = reading_of(row)?;
    let mut values: Values = read.into_iter().map(|f| (f.field, Some(f.value))).collect();
    let read = values.clone();
    format_tax_ids(&mut values);
    let fields = names()
        .map(|field| LabCaseFieldDto {
            field: field.to_string(),
            value: values.get(field).cloned().flatten(),
            read: read.get(field).cloned().flatten(),
        })
        .collect();
    Ok(LabReviewDetailDto {
        summary: summary(row)?,
        content_type: row.content_type.clone(),
        fields,
        lines,
        read_model: row.read_fields.as_ref().and(row.model.clone()),
    })
}

async fn audit(tx: &mut TenantTx, actor: Uuid, action: &str, id: Uuid) -> Result<(), ApiError> {
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: "laboratory",
        target_type: "case_review",
        target_key: &id.to_string(),
        before: None,
        after: None,
    })
    .await
    .map_err(|e| internal(&e))
}

#[derive(serde::Deserialize)]
struct ListQuery {
    #[serde(default)]
    deleted: bool,
    state: Option<String>,
}

async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<LabReviewListDto>, ApiError> {
    gate(&principal)?;
    let wanted = match query.state.as_deref() {
        None => None,
        Some("reading") => Some(true),
        Some("to-review") => Some(false),
        Some(_) => return Err(refuse("/state", "Usá reading o to-review.")),
    };
    let mut tx = begin(&state, &principal.tenant).await?;
    let (reading, to_review) = waiting(&mut tx).await?;
    let rows = tx
        .lab_reviews(query.deleted)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let reviews = rows
        .iter()
        .filter(|r| wanted.is_none_or(|w| is_reading(r) == w))
        .map(summary)
        .collect::<Result<_, _>>()?;
    Ok(Json(LabReviewListDto {
        reviews,
        reading,
        to_review,
    }))
}

async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabReviewDetailDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    waiting(&mut tx).await?;
    let row = find(&mut tx, &id, false).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(detail(&row)?))
}

async fn file(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = find(&mut tx, &id, false).await?;
    let object = tx
        .find_stored_object(row.object_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    drop(tx);
    let scope = Scope::new(principal.tenant.id(), ARCONTE).map_err(|e| ApiError::internal(&e))?;
    let key = ObjectKey::parse(&object.object_key).map_err(|e| ApiError::internal(&e))?;
    let found = state.storage.get(&scope, &key).await?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, row.content_type),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CONTENT_DISPOSITION, "inline".to_string()),
        ],
        found.bytes,
    )
        .into_response())
}

async fn upload(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabReviewDetailDto>), ApiError> {
    run_gate(&principal)?;
    let req: LabReviewUploadRequest = parse_json(&body)?;
    drop(body);
    let file_name = clean_name(&req.file_name.replace('\0', ""));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&req.base64)
        .map_err(|_| refuse("/base64", "Subí un PDF o una imagen JPG, PNG o WebP."))?;
    let content_type =
        judge(&file_name, &bytes).map_err(|(_, reason)| refuse("/base64", &reason))?;
    reading_available(&state.outbound)?;
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    // On its own task: a request that is dropped must not leave the file without its row.
    let out =
        tokio::spawn(
            async move { store(&state, &principal, &file_name, content_type, &bytes).await },
        )
        .await
        .map_err(|e| ApiError::internal(&e))??;
    Ok((StatusCode::CREATED, Json(out)))
}

/// The file goes up before the company's lock is taken, and is removed when nothing keeps it.
async fn store(
    state: &AppState,
    principal: &Principal,
    file_name: &str,
    content_type: &str,
    bytes: &[u8],
) -> Result<LabReviewDetailDto, ApiError> {
    let sha256 = format!("{:x}", Sha256::digest(bytes));
    let mut tx = begin(state, &principal.tenant).await?;
    ensure_room(&mut tx, &sha256).await?;
    drop(tx);

    let scope = Scope::new(principal.tenant.id(), ARCONTE).map_err(|e| ApiError::internal(&e))?;
    let key = ObjectKey::generate(&scope);
    let policy = UploadPolicy {
        max_bytes: UPLOAD_MAX_BYTES,
        allowed_content_types: &UPLOAD_CONTENT_TYPES,
    };
    let put = state
        .storage
        .put_at(&scope, &key, &policy, content_type, bytes)
        .await;
    if let Err(e) = put {
        delete_quietly(&state.storage, &scope, &key).await;
        return Err(e.into());
    }

    let actor = principal.user.id;
    let mut committing = false;
    let kept = async {
        let mut tx = begin(state, &principal.tenant).await?;
        running(&mut tx, principal).await?;
        ensure_room(&mut tx, &sha256).await?;
        let object_key = key.to_string();
        let size = i64::try_from(bytes.len()).map_err(|e| ApiError::internal(&e))?;
        let object = tx
            .record_stored_object(&NewStoredObject {
                module_key: ARCONTE,
                object_key: &object_key,
                content_type,
                size_bytes: size,
                sha256: &sha256,
                created_by: Some(actor),
            })
            .await
            .map_err(|e| internal(&e))?;
        let id = new_id();
        tx.insert_lab_review(&NewLabReview {
            id,
            object_id: object.id,
            file_name,
            content_type,
            size_bytes: size,
            sha256: &sha256,
            actor,
        })
        .await
        .map_err(|e| internal(&e))?;
        audit(&mut tx, actor, "upload", id).await?;
        crate::lab_reading::ensure_waiting_job(&mut tx)
            .await
            .map_err(|e| internal(&e))?;
        let out = detail(&find(&mut tx, &id.to_string(), false).await?)?;
        committing = true;
        tx.commit().await.map_err(|e| internal(&e))?;
        Ok::<_, ApiError>(out)
    }
    .await;
    if kept.is_err() {
        if committing {
            tracing::warn!(event = "lab.review.commit_unknown", object_key = %key);
        } else {
            delete_quietly(&state.storage, &scope, &key).await;
        }
    }
    kept
}

/// «Leer de nuevo»: only one without a reading is asked again. One already waiting stays as it is.
async fn read_again(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabReviewDetailDto>, ApiError> {
    run_gate(&principal)?;
    reading_available(&state.outbound)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    running(&mut tx, &principal).await?;
    let row = find(&mut tx, &id, false).await?;
    match row.state.as_str() {
        "read" => {
            return Err(ApiError::conflict(
                code::LAB_REVIEW_READ,
                "Este archivo ya está leído.",
            ));
        }
        "unread" => {
            tx.queue_lab_review(row.id, actor)
                .await
                .map_err(|e| internal(&e))?;
            audit(&mut tx, actor, "read", row.id).await?;
            crate::lab_reading::ensure_waiting_job(&mut tx)
                .await
                .map_err(|e| internal(&e))?;
        }
        _ => {}
    }
    let out = detail(&find(&mut tx, &id, false).await?)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// The case is born here, by the rules of creating one (S15-S17), in one transaction.
async fn confirm(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<LabReviewConfirmResponse>), ApiError> {
    gate(&principal)?;
    let req: LabReviewConfirmRequest = parse_json(&body)?;
    let mut problems = Fields::new();
    let mut values = checked(&req.fields, &mut problems);
    let lines = checked_lines(&req.lines, &mut problems);
    finish(problems)?;
    format_tax_ids(&mut values);
    for field in names() {
        values.entry(field.to_string()).or_default();
    }
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
    let row = find(&mut tx, &id, false).await?;
    if is_reading(&row) {
        return Err(ApiError::conflict(
            code::LAB_REVIEW_READING,
            "Todavía se está leyendo este archivo. Esperá a que termine.",
        ));
    }
    let mut data = case_data(&values, &lines, req.severe)?;
    let reading = row.read_fields.as_ref().and(row.model.as_deref());
    let new = NewLabCase {
        id: new_id(),
        object_id: row.object_id,
        file_name: &row.file_name,
        content_type: &row.content_type,
        size_bytes: row.size_bytes,
        sha256: &row.sha256,
        origin: "upload",
        source_document_id: None,
        read_model: reading,
        read_fields: row.read_fields.as_deref(),
        read_lines: row.read_lines.as_deref(),
        actor,
    };
    let kept = add_case(&mut tx, &new, &mut data, &values, &lines).await?;
    tx.confirm_lab_review(row.id, new.id, actor)
        .await
        .map_err(|e| internal(&e))?;
    audit(&mut tx, actor, "confirm", row.id).await?;
    let rows = tx.lab_reviews(false).await.map_err(|e| internal(&e))?;
    let ready = || rows.iter().filter(|r| !is_reading(r));
    let next_id = ready()
        .find(|r| (r.created_at, r.id) > (row.created_at, row.id))
        .or_else(|| ready().next())
        .map(|r| r.id.to_string());
    let (reading, to_review) = waiting(&mut tx).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(LabReviewConfirmResponse {
            case: kept.case,
            next_id,
            reading,
            to_review,
        }),
    ))
}

async fn delete(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabCaseActionDto>, ApiError> {
    gate(&principal)?;
    let req: LabCaseIdsRequest = parse_json(&body)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
    let rows = tx
        .lab_reviews_by_id(&case_ids(&req.ids))
        .await
        .map_err(|e| internal(&e))?;
    let mut changed = 0;
    for row in rows
        .iter()
        .filter(|r| r.case_id.is_none() && r.deleted_at.is_none())
    {
        tx.set_lab_review_deleted(row.id, true, actor)
            .await
            .map_err(|e| internal(&e))?;
        audit(&mut tx, actor, "delete", row.id).await?;
        changed += 1;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(done(changed, 0))
}

/// As with cases: one whose file is held again stays deleted, and that is said when it is all
/// there was to restore.
async fn restore(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabCaseActionDto>, ApiError> {
    gate(&principal)?;
    let req: LabCaseIdsRequest = parse_json(&body)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
    let rows = tx
        .lab_reviews_by_id(&case_ids(&req.ids))
        .await
        .map_err(|e| internal(&e))?;
    let (mut changed, mut repeated) = (0, false);
    let mut live = tx.live_lab_case_count().await.map_err(|e| internal(&e))?;
    for row in rows
        .iter()
        .filter(|r| r.case_id.is_none() && r.deleted_at.is_some())
    {
        if tx
            .lab_file_is_a_case(&row.sha256)
            .await
            .map_err(|e| internal(&e))?
        {
            repeated = true;
            continue;
        }
        if live >= MAX_LAB_CASES {
            return Err(full());
        }
        tx.set_lab_review_deleted(row.id, false, actor)
            .await
            .map_err(|e| internal(&e))?;
        audit(&mut tx, actor, "restore", row.id).await?;
        live += 1;
        changed += 1;
    }
    if changed == 0 && repeated {
        return Err(duplicate());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(done(changed, 0))
}
