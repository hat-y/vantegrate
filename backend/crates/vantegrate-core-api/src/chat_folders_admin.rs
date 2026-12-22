//! Chat folder administration (T62, S2, S35, ADR-0001 D58) at the legacy paths the web Setup BFF
//! already calls (outside `/api/v1`, like the console, D54). Port of braviktools-back
//! `src/modules/chat/console/folders.{routes,service,repo}.ts` (admin half). Every route needs the
//! `sellium-chat` licence (403 `MODULE_NOT_LICENSED`, first) and then `setup:manage` (403
//! `FORBIDDEN`; TS `requireAdmin`). Every write (folders, rules, visibility) also needs
//! `tool.chat-folders:execute`, asked again inside its transaction; the reads stay `setup:manage`.
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /api/chat/folders/admin` | 200 `{folders, unfiledCount}` (archived included) | |
//! | `POST /api/chat/folders/admin` | 201 folder | 400, 409 `DUPLICATE_FOLDER_KEY` |
//! | `PATCH /api/chat/folders/{id}` | 200 folder | 400, 404 `FOLDER_NOT_FOUND` |
//! | `GET /api/chat/folder-rules` | 200 rules (highest priority first) | |
//! | `POST /api/chat/folder-rules` | 201 rule | 400, 404 `FOLDER_NOT_FOUND`, 409 `FOLDER_ARCHIVED` |
//! | `PATCH /api/chat/folder-rules/{id}` | 200 rule | 400, 404 `FOLDER_RULE_NOT_FOUND`/`FOLDER_NOT_FOUND`, 409 `FOLDER_ARCHIVED` |
//! | `DELETE /api/chat/folder-rules/{id}` | 204 | 404 `FOLDER_RULE_NOT_FOUND` |
//!
//! Folders are archived (`archived: true`), never deleted, and keep their conversations. Every
//! change is audited in `setup_audit_trail` (section `chat`); a change that alters nothing is a
//! 200 that writes nothing. Unknown members are a 400 naming them, a body problem comes before
//! the 404 of an id, and a malformed id is the 404 of an unknown one.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::chat::{ChatChannel, FolderPatch, NewRule, RulePatch};
use vantegrate_core_store::chat_folders::{AdminFolder, AdminRule, RuleWrite};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::chat::{
    ChatFolderAdminDto, ChatFolderRuleDto, ChatFoldersAdminDto, MAX_FOLDER_KEY_CHARS,
    MAX_FOLDER_LABEL_CHARS,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{ChatFoldersWrite, RequireCapability, SetupManage, recheck};
use crate::error::{ApiError, code};
use crate::modules::ConsoleLicence;
use crate::permission_sets::{begin, internal, iso};

const CHANNELS: [&str; 5] = ["Whatsapp", "Instagram", "TikTok", "Web", "Email"];
const NO_CRITERIA: &str = "at least one match criterion is required";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/chat/folders/admin",
            get(list_folders).post(create_folder),
        )
        .route("/api/chat/folders/{id}", patch(update_folder))
        .route("/api/chat/folder-rules", get(list_rules).post(create_rule))
        .route(
            "/api/chat/folder-rules/{id}",
            patch(update_rule).delete(delete_rule),
        )
}

// ---- Parsing ------------------------------------------------------------------------------

fn field(pointer: &str, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }
}

/// A JSON object body whose members are all in `allowed` (an unknown member is a 400 naming it).
fn object_body(body: &Bytes, allowed: &[&str]) -> Result<Map<String, Value>, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(ApiError::validation(vec![field(
            "",
            "request body must be a JSON object",
        )]));
    };
    let unknown: Vec<FieldError> = map
        .keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .map(|k| {
            let pointer = format!("/{}", k.replace('~', "~0").replace('/', "~1"));
            field(&pointer, format!("unknown member {k}"))
        })
        .collect();
    if unknown.is_empty() {
        Ok(map)
    } else {
        Err(ApiError::validation(unknown))
    }
}

/// Text of `member` (trimmed, 1..=`max` characters); `required` members must be present.
fn text(
    map: &Map<String, Value>,
    member: &str,
    max: usize,
    required: bool,
    errors: &mut Vec<FieldError>,
) -> Option<String> {
    let pointer = format!("/{member}");
    match map.get(member) {
        None if !required => None,
        None => {
            errors.push(field(&pointer, format!("{member} is required")));
            None
        }
        Some(Value::String(s)) if s.contains('\0') => {
            errors.push(field(
                &pointer,
                format!("{member} must not contain NUL characters"),
            ));
            None
        }
        Some(Value::String(s)) if s.trim().is_empty() => {
            errors.push(field(&pointer, format!("{member} must not be empty")));
            None
        }
        Some(Value::String(s)) if s.trim().chars().count() > max => {
            errors.push(field(
                &pointer,
                format!("{member} exceeds {max} characters"),
            ));
            None
        }
        Some(Value::String(s)) => Some(s.trim().to_string()),
        Some(_) => {
            errors.push(field(&pointer, format!("{member} must be text")));
            None
        }
    }
}

/// A JSON integer that fits an `i32` (a float, even `1.0`, is refused). `null` is refused too.
fn int(map: &Map<String, Value>, member: &str, errors: &mut Vec<FieldError>) -> Option<i32> {
    match map.get(member)? {
        Value::Number(n) => match n.as_i64().and_then(|v| i32::try_from(v).ok()) {
            Some(v) => Some(v),
            None => {
                errors.push(field(
                    &format!("/{member}"),
                    format!(
                        "{member} must be an integer between {} and {}",
                        i32::MIN,
                        i32::MAX
                    ),
                ));
                None
            }
        },
        _ => {
            errors.push(field(
                &format!("/{member}"),
                format!("{member} must be an integer"),
            ));
            None
        }
    }
}

fn boolean(map: &Map<String, Value>, member: &str, errors: &mut Vec<FieldError>) -> Option<bool> {
    match map.get(member)? {
        Value::Bool(b) => Some(*b),
        _ => {
            errors.push(field(
                &format!("/{member}"),
                format!("{member} must be true or false"),
            ));
            None
        }
    }
}

/// A nullable boolean matcher: absent = `None`, `null` = `Some(None)`.
fn nullable_bool(
    map: &Map<String, Value>,
    member: &str,
    errors: &mut Vec<FieldError>,
) -> Option<Option<bool>> {
    match map.get(member)? {
        Value::Null => Some(None),
        Value::Bool(b) => Some(Some(*b)),
        _ => {
            errors.push(field(
                &format!("/{member}"),
                format!("{member} must be true, false or null"),
            ));
            None
        }
    }
}

fn nullable_channel(
    map: &Map<String, Value>,
    errors: &mut Vec<FieldError>,
) -> Option<Option<ChatChannel>> {
    match map.get("matchChannel")? {
        Value::Null => Some(None),
        Value::String(s) if CHANNELS.contains(&s.as_str()) => Some(ChatChannel::parse(s)),
        _ => {
            errors.push(field(
                "/matchChannel",
                format!(
                    "matchChannel must be one of {} or null",
                    CHANNELS.join(", ")
                ),
            ));
            None
        }
    }
}

/// `^[a-z][a-z0-9_-]*$`, 2..=64 characters (TS `folderKey`).
fn folder_slug(map: &Map<String, Value>, errors: &mut Vec<FieldError>) -> Option<String> {
    let Some(Value::String(slug)) = map.get("key") else {
        let detail = if map.contains_key("key") {
            "key must be text"
        } else {
            "key is required"
        };
        errors.push(field("/key", detail));
        return None;
    };
    let mut chars = slug.chars();
    let valid = (2..=MAX_FOLDER_KEY_CHARS).contains(&slug.chars().count())
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
    if valid {
        Some(slug.clone())
    } else {
        errors.push(field(
            "/key",
            format!(
                "key must be 2-{MAX_FOLDER_KEY_CHARS} characters: a lowercase letter, then lowercase letters, digits, '_' or '-'"
            ),
        ));
        None
    }
}

fn uuid_member(
    map: &Map<String, Value>,
    member: &str,
    errors: &mut Vec<FieldError>,
) -> Option<Uuid> {
    let pointer = format!("/{member}");
    match map.get(member) {
        None => {
            errors.push(field(&pointer, format!("{member} is required")));
            None
        }
        Some(Value::String(s)) => match Uuid::parse_str(s) {
            Ok(id) => Some(id),
            Err(_) => {
                errors.push(field(&pointer, format!("{member} must be a UUID")));
                None
            }
        },
        Some(_) => {
            errors.push(field(&pointer, format!("{member} must be a UUID")));
            None
        }
    }
}

#[derive(Debug)]
struct CreateFolder {
    slug: String,
    label: String,
    sort_order: Option<i32>,
}

fn parse_create_folder(body: &Bytes) -> Result<CreateFolder, ApiError> {
    let map = object_body(body, &["key", "label", "sortOrder"])?;
    let mut errors = Vec::new();
    let slug = folder_slug(&map, &mut errors);
    let label = text(&map, "label", MAX_FOLDER_LABEL_CHARS, true, &mut errors);
    let sort_order = int(&map, "sortOrder", &mut errors);
    match (slug, label, errors.is_empty()) {
        (Some(slug), Some(label), true) => Ok(CreateFolder {
            slug,
            label,
            sort_order,
        }),
        _ => Err(ApiError::validation(errors)),
    }
}

fn parse_update_folder(body: &Bytes) -> Result<FolderPatch, ApiError> {
    let map = object_body(body, &["label", "sortOrder", "archived"])?;
    let mut errors = Vec::new();
    let patch = FolderPatch {
        label: text(&map, "label", MAX_FOLDER_LABEL_CHARS, false, &mut errors),
        sort_order: int(&map, "sortOrder", &mut errors),
        archived: boolean(&map, "archived", &mut errors),
    };
    if errors.is_empty() {
        Ok(patch)
    } else {
        Err(ApiError::validation(errors))
    }
}

const RULE_MEMBERS: [&str; 8] = [
    "folderId",
    "name",
    "matchChannel",
    "matchNeedsHuman",
    "matchIsHitl",
    "matchIsClosed",
    "enabled",
    "priority",
];

fn parse_create_rule(body: &Bytes) -> Result<NewRule, ApiError> {
    let map = object_body(body, &RULE_MEMBERS)?;
    let mut errors = Vec::new();
    let folder_id = uuid_member(&map, "folderId", &mut errors);
    let name = text(&map, "name", MAX_FOLDER_LABEL_CHARS, true, &mut errors);
    let channel = nullable_channel(&map, &mut errors).flatten();
    let needs_human = nullable_bool(&map, "matchNeedsHuman", &mut errors).flatten();
    let is_hitl = nullable_bool(&map, "matchIsHitl", &mut errors).flatten();
    let is_closed = nullable_bool(&map, "matchIsClosed", &mut errors).flatten();
    let enabled = boolean(&map, "enabled", &mut errors);
    let priority = int(&map, "priority", &mut errors);
    if errors.is_empty()
        && channel.is_none()
        && needs_human.is_none()
        && is_hitl.is_none()
        && is_closed.is_none()
    {
        errors.push(field("", NO_CRITERIA));
    }
    match (folder_id, name, errors.is_empty()) {
        (Some(folder_id), Some(name), true) => Ok(NewRule {
            folder_id,
            name,
            match_channel: channel,
            match_needs_human: needs_human,
            match_is_hitl: is_hitl,
            match_is_closed: is_closed,
            enabled: enabled.unwrap_or(true),
            priority: priority.unwrap_or(0),
        }),
        _ => Err(ApiError::validation(errors)),
    }
}

fn parse_update_rule(body: &Bytes) -> Result<RulePatch, ApiError> {
    let map = object_body(body, &RULE_MEMBERS)?;
    let mut errors = Vec::new();
    let folder_id = map
        .contains_key("folderId")
        .then(|| uuid_member(&map, "folderId", &mut errors))
        .flatten();
    let patch = RulePatch {
        folder_id,
        name: text(&map, "name", MAX_FOLDER_LABEL_CHARS, false, &mut errors),
        match_channel: nullable_channel(&map, &mut errors),
        match_needs_human: nullable_bool(&map, "matchNeedsHuman", &mut errors),
        match_is_hitl: nullable_bool(&map, "matchIsHitl", &mut errors),
        match_is_closed: nullable_bool(&map, "matchIsClosed", &mut errors),
        enabled: boolean(&map, "enabled", &mut errors),
        priority: int(&map, "priority", &mut errors),
    };
    if errors.is_empty() {
        Ok(patch)
    } else {
        Err(ApiError::validation(errors))
    }
}

// ---- Rendering ----------------------------------------------------------------------------

fn render_folder(f: AdminFolder, with_count: bool) -> ChatFolderAdminDto {
    ChatFolderAdminDto {
        id: f.id.to_string(),
        key: f.key,
        label: f.label,
        sort_order: f.sort_order,
        archived_at: f.archived_at.map(iso),
        conversation_count: with_count.then_some(f.conversation_count),
        created_at: iso(f.created_at),
        updated_at: iso(f.updated_at),
    }
}

fn render_rule(r: AdminRule) -> ChatFolderRuleDto {
    ChatFolderRuleDto {
        id: r.id.to_string(),
        folder_id: r.folder_id.to_string(),
        name: r.name,
        match_channel: r.match_channel,
        match_needs_human: r.match_needs_human,
        match_is_hitl: r.match_is_hitl,
        match_is_closed: r.match_is_closed,
        enabled: r.enabled,
        priority: r.priority,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
    }
}

fn folder_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::FOLDER_NOT_FOUND,
        "folder not found",
    )
}

fn rule_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::FOLDER_RULE_NOT_FOUND,
        "folder rule not found",
    )
}

/// A malformed id cannot name a row of this tenant: 404, like an unknown one.
fn parse_id(raw: &str, not_found: fn() -> ApiError) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| not_found())
}

/// The answer of a rule write that did not save; `Saved` is handled by the caller.
fn refusal(outcome: RuleWrite) -> ApiError {
    match outcome {
        RuleWrite::RuleNotFound => rule_not_found(),
        RuleWrite::FolderNotFound => folder_not_found(),
        RuleWrite::FolderArchived => ApiError::conflict(
            code::FOLDER_ARCHIVED,
            "an archived folder cannot receive rules",
        ),
        RuleWrite::NoCriteria => ApiError::validation(vec![field("", NO_CRITERIA)]),
        RuleWrite::Saved(_) => unreachable!("a saved rule is not a refusal"),
    }
}

// ---- Handlers -----------------------------------------------------------------------------

async fn list_folders(
    State(state): State<AppState>,
    licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<ChatFoldersAdminDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let folders = tx
        .list_chat_folders_admin_in(licence.arconte_only)
        .await
        .map_err(|e| internal(&e))?;
    let unfiled_count = tx
        .count_unfiled_chat_conversations_in(licence.arconte_only)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ChatFoldersAdminDto {
        folders: folders
            .into_iter()
            .map(|f| render_folder(f, true))
            .collect(),
        unfiled_count,
    }))
}

async fn create_folder(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<ChatFoldersWrite>,
    body: Bytes,
) -> Result<(StatusCode, Json<ChatFolderAdminDto>), ApiError> {
    let CreateFolder {
        slug,
        label,
        sort_order,
    } = parse_create_folder(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<ChatFoldersWrite>(&mut tx, guard.principal.user.id).await?;
    let folder = tx
        .create_chat_folder_audited(&slug, &label, sort_order, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::conflict(
                code::DUPLICATE_FOLDER_KEY,
                format!("Ya existe una carpeta con la clave '{slug}'"),
            )
        })?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(render_folder(folder, false))))
}

async fn update_folder(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<ChatFoldersWrite>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatFolderAdminDto>, ApiError> {
    let patch = parse_update_folder(&body)?;
    let id = parse_id(&raw_id, folder_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<ChatFoldersWrite>(&mut tx, guard.principal.user.id).await?;
    let folder = tx
        .update_chat_folder_audited(id, &patch, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(folder_not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render_folder(folder, false)))
}

async fn list_rules(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<Vec<ChatFolderRuleDto>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rules = tx
        .list_chat_folder_rules_admin()
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(rules.into_iter().map(render_rule).collect()))
}

async fn create_rule(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<ChatFoldersWrite>,
    body: Bytes,
) -> Result<(StatusCode, Json<ChatFolderRuleDto>), ApiError> {
    let rule = parse_create_rule(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<ChatFoldersWrite>(&mut tx, guard.principal.user.id).await?;
    match tx
        .create_chat_folder_rule_audited(&rule, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        RuleWrite::Saved(saved) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok((StatusCode::CREATED, Json(render_rule(saved))))
        }
        refused => Err(refusal(refused)),
    }
}

async fn update_rule(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<ChatFoldersWrite>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatFolderRuleDto>, ApiError> {
    let patch = parse_update_rule(&body)?;
    let id = parse_id(&raw_id, rule_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<ChatFoldersWrite>(&mut tx, guard.principal.user.id).await?;
    match tx
        .update_chat_folder_rule_audited(id, &patch, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        RuleWrite::Saved(saved) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(Json(render_rule(saved)))
        }
        refused => Err(refusal(refused)),
    }
}

async fn delete_rule(
    State(state): State<AppState>,
    _licence: ConsoleLicence,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<ChatFoldersWrite>,
    Path(raw_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = parse_id(&raw_id, rule_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<ChatFoldersWrite>(&mut tx, guard.principal.user.id).await?;
    if !tx
        .delete_chat_folder_rule_audited(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(rule_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body(v: Value) -> Bytes {
        Bytes::from(v.to_string())
    }

    fn pointers(e: ApiError) -> Vec<String> {
        e.errors.into_iter().map(|f| f.pointer).collect()
    }

    #[test]
    fn a_folder_slug_is_lowercase_and_the_label_is_trimmed_text() {
        let ok = parse_create_folder(&body(
            json!({"key": "ventas-1", "label": "  Ventas  ", "sortOrder": 5}),
        ))
        .unwrap();
        assert_eq!(
            (ok.slug.as_str(), ok.label.as_str(), ok.sort_order),
            ("ventas-1", "Ventas", Some(5))
        );
        let bare = parse_create_folder(&body(json!({"key": "ab", "label": "x"}))).unwrap();
        assert_eq!(bare.sort_order, None);
        for (bad, pointer) in [
            (json!({"key": "a", "label": "x"}), "/key"),
            (json!({"key": "Ab", "label": "x"}), "/key"),
            (json!({"key": "1ab", "label": "x"}), "/key"),
            (json!({"key": "a b", "label": "x"}), "/key"),
            (json!({"key": "a".repeat(65), "label": "x"}), "/key"),
            (json!({"label": "x"}), "/key"),
            (json!({"key": 5, "label": "x"}), "/key"),
            (json!({"key": "ab"}), "/label"),
            (json!({"key": "ab", "label": "   "}), "/label"),
            (json!({"key": "ab", "label": "x".repeat(121)}), "/label"),
            (
                json!({"key": "ab", "label": "x", "sortOrder": 1.5}),
                "/sortOrder",
            ),
            (
                json!({"key": "ab", "label": "x", "sortOrder": "1"}),
                "/sortOrder",
            ),
            (
                json!({"key": "ab", "label": "x", "sortOrder": null}),
                "/sortOrder",
            ),
            (
                json!({"key": "ab", "label": "x", "sortOrder": 3_000_000_000_i64}),
                "/sortOrder",
            ),
            (json!({"key": "ab", "label": "x", "id": "z"}), "/id"),
        ] {
            let err = parse_create_folder(&body(bad.clone())).expect_err("rejected");
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
            assert_eq!(pointers(err), [pointer], "{bad}");
        }
    }

    #[test]
    fn a_folder_patch_carries_only_what_was_sent() {
        let p = parse_update_folder(&body(json!({}))).unwrap();
        assert!(p.label.is_none() && p.sort_order.is_none() && p.archived.is_none());
        let p = parse_update_folder(&body(
            json!({"label": "Z", "sortOrder": -3, "archived": true}),
        ))
        .unwrap();
        assert_eq!(
            (p.label.as_deref(), p.sort_order, p.archived),
            (Some("Z"), Some(-3), Some(true))
        );
        for (bad, pointer) in [
            (json!({"archived": "yes"}), "/archived"),
            (json!({"archived": null}), "/archived"),
            (json!({"label": ""}), "/label"),
            (json!({"key": "other"}), "/key"),
        ] {
            let err = parse_update_folder(&body(bad.clone())).expect_err("rejected");
            assert_eq!(pointers(err), [pointer], "{bad}");
        }
    }

    #[test]
    fn a_new_rule_needs_a_matcher_and_validates_every_member() {
        let folder = Uuid::now_v7().to_string();
        let ok = parse_create_rule(&body(json!({
            "folderId": folder, "name": "Web", "matchChannel": "Web", "matchIsClosed": null
        })))
        .unwrap();
        assert_eq!(ok.match_channel, Some(ChatChannel::Web));
        assert_eq!(
            (ok.enabled, ok.priority, ok.match_is_closed),
            (true, 0, None)
        );
        let err = parse_create_rule(&body(json!({"folderId": folder, "name": "n"}))).unwrap_err();
        assert_eq!(pointers(err), [""]);
        let err = parse_create_rule(&body(json!({
            "folderId": folder, "name": "n", "matchChannel": null, "matchIsHitl": null
        })))
        .unwrap_err();
        assert_eq!(pointers(err), [""]);
        let base = |extra: Value| {
            let mut m = json!({"folderId": folder, "name": "n", "matchIsHitl": true});
            for (k, v) in extra.as_object().unwrap() {
                m[k] = v.clone();
            }
            m
        };
        for (bad, pointer) in [
            (json!({"name": "n", "matchIsHitl": true}), "/folderId"),
            (
                json!({"folderId": "12", "name": "n", "matchIsHitl": true}),
                "/folderId",
            ),
            (json!({"folderId": folder, "matchIsHitl": true}), "/name"),
            (base(json!({"matchChannel": "Telegram"})), "/matchChannel"),
            (base(json!({"matchChannel": "web"})), "/matchChannel"),
            (base(json!({"matchNeedsHuman": "true"})), "/matchNeedsHuman"),
            (base(json!({"matchIsHitl": 1})), "/matchIsHitl"),
            (base(json!({"enabled": null})), "/enabled"),
            (base(json!({"priority": 1.5})), "/priority"),
            (base(json!({"priority": "2"})), "/priority"),
            (base(json!({"color": "red"})), "/color"),
        ] {
            let err = parse_create_rule(&body(bad.clone())).expect_err("rejected");
            assert_eq!(pointers(err), [pointer], "{bad}");
        }
    }

    #[test]
    fn a_rule_patch_tells_clearing_a_matcher_from_leaving_it() {
        let p = parse_update_rule(&body(json!({}))).unwrap();
        assert!(p.match_channel.is_none() && p.match_is_hitl.is_none() && p.folder_id.is_none());
        let p = parse_update_rule(&body(json!({
            "matchChannel": null, "matchIsHitl": false, "priority": -1, "enabled": false
        })))
        .unwrap();
        assert_eq!(p.match_channel, Some(None));
        assert_eq!(p.match_is_hitl, Some(Some(false)));
        assert_eq!((p.priority, p.enabled), (Some(-1), Some(false)));
        for (bad, pointer) in [
            (json!({"folderId": null}), "/folderId"),
            (json!({"folderId": "nope"}), "/folderId"),
            (json!({"name": null}), "/name"),
            (json!({"matchChannel": "Fax"}), "/matchChannel"),
        ] {
            let err = parse_update_rule(&body(bad.clone())).expect_err("rejected");
            assert_eq!(pointers(err), [pointer], "{bad}");
        }
    }

    #[test]
    fn non_object_and_malformed_bodies_are_400() {
        for raw in ["[]", "5", "null", "{", ""] {
            let err = parse_update_folder(&Bytes::from(raw.to_string())).expect_err(raw);
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{raw}");
        }
    }
}
