//! Discovery routes for any authenticated user (T10a, TS routes 14-15): `GET /api/v1/objects` and
//! `GET /api/v1/objects/:apiName/schema`. No `setup:manage` needed (TS: any session); what a user
//! may do with the records is decided by the `object/<resource>` capabilities (T10b).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::routing::get;
use serde_json::Value;
use vantegrate_core_metadata::builtin;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_types::custom_objects::{FieldList, ObjectList, ObjectSchema};
use vantegrate_core_types::grants::{Action, ResourceType, SETUP_KEY};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::custom_objects::{list_query, load_by_api_name, object_list};
use crate::error::ApiError;
use crate::permission_sets::begin;
use crate::records::{CURRENCY_KEY, field_allowed, tenant_currency};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/{api_name}/schema", get(schema))
        .merge(crate::records::routes())
        .merge(crate::sharing::routes())
        .merge(crate::views::routes())
}

/// What an object's fields are to this person, the one description every reader takes: only the
/// ones it may read (FLS, S28), each flagged with whether it may edit it, and what the standard
/// ones are (S27).
pub(crate) async fn describe(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    fields: &mut FieldList,
) -> Result<(), ApiError> {
    let currency = tenant_currency(tx, object).await?;
    fields.items.retain_mut(|f| {
        let key = payload_key(&f.api_name);
        let is_currency = key == CURRENCY_KEY;
        let readable = field_allowed(&principal.capabilities, object, key, Action::Read);
        f.editable =
            Some(readable && field_allowed(&principal.capabilities, object, key, Action::Edit));
        if object.is_system {
            builtin::present(&object.api_name, f);
        } else {
            builtin::present_own(f);
        }
        if let Some(currency) = currency.as_ref().filter(|_| is_currency && f.is_standard) {
            f.default_value = Value::String(currency.clone());
        }
        readable
    });
    fields.total = fields.items.len() as i64;
    Ok(())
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

/// 200 `{object, fields}` with the ACTIVE fields the caller may read, each with `editable` (all
/// active or not with `?includeInactive=true|1`);
/// 404 `OBJECT_NOT_FOUND`; then 403 `FORBIDDEN` without `read` on the object unless the caller
/// holds `setup:manage` (T26, like the record routes; TS answered any session); then 404
/// `OBJECT_INACTIVE` for a disabled object unless `includeInactive` is given, so a caller without
/// access cannot tell an inactive object from an active one (T28). The flag is parsed leniently,
/// as in TS: any other value is false.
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
    // Administrators read the metadata of every object (they already do through the admin
    // routes); everybody else needs `read` on the object, like the record routes.
    if !principal
        .capabilities
        .allows(ResourceType::Setup, SETUP_KEY, Action::Manage)
    {
        principal.require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )?;
    }
    if !object.is_active && !include_inactive {
        return Err(crate::custom_objects::not_found(
            "OBJECT_INACTIVE",
            "Object is inactive",
        ));
    }
    let mut fields = field_list(&mut tx, &object, !include_inactive).await?;
    describe(&mut tx, &principal, &object, &mut fields).await?;
    Ok(Json(ObjectSchema {
        object: object.dto(),
        fields,
    }))
}
