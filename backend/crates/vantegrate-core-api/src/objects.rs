//! Discovery routes for any authenticated user (T10a, TS routes 14-15): `GET /api/v1/objects` and
//! `GET /api/v1/objects/:apiName/schema`. No `setup:manage` needed (TS: any session); what a user
//! may do with the records is decided by the `object/<resource>` capabilities (T10b).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::routing::get;
use vantegrate_core_types::custom_objects::{ObjectList, ObjectSchema};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::custom_objects::{list_query, load_by_api_name, object_list};
use crate::error::ApiError;
use crate::permission_sets::begin;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/{api_name}/schema", get(schema))
        .merge(crate::records::routes())
        .merge(crate::sharing::routes())
}

async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ObjectList>, ApiError> {
    let q = list_query(&query)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    object_list(&mut tx, &q).await
}

/// 200 `{object, fields}` with the ACTIVE fields (all of them with `?includeInactive=true|1`);
/// 404 `OBJECT_NOT_FOUND`, and 404 `OBJECT_INACTIVE` for a disabled object unless
/// `includeInactive` is given. The flag is parsed leniently, as in TS: any other value is false.
async fn schema(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ObjectSchema>, ApiError> {
    let include_inactive = matches!(
        query.get("includeInactive").map(String::as_str),
        Some("true" | "1")
    );
    let mut tx = begin(&state, &principal.tenant).await?;
    let object = load_by_api_name(&mut tx, &api_name).await?;
    if !object.is_active && !include_inactive {
        return Err(crate::custom_objects::not_found(
            "OBJECT_INACTIVE",
            "Object is inactive",
        ));
    }
    let fields = field_list(&mut tx, &object, !include_inactive).await?;
    Ok(Json(ObjectSchema {
        object: object.dto(),
        fields,
    }))
}
