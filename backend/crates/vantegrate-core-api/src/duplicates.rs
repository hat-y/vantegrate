//! Duplicates (sellium-records S12, S13). `GET /api/v1/sellium/customers/{id}/twins` is a notice:
//! it never refuses a write. A live product's SKU is refused to the others, and a customer's
//! e-mail has to look like one; both are checked by every record write (`crate::records`).

use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::duplicates::TwinFields;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::duplicates::{CustomerTwinDto, CustomerTwinsDto};
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::{load_by_api_name, object_not_found};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::records::{ALWAYS_READABLE, field_allowed, record_id, record_not_found};

const CUSTOMER: &str = "Customer";
const PRODUCT: &str = "Product";
const EMAIL: &str = "email";
const SKU: &str = "sku";

pub fn routes() -> Router<AppState> {
    Router::new().route("/customers/{id}/twins", get(twins))
}

async fn twins(
    State(state): State<AppState>,
    principal: Principal,
    Path(raw_id): Path<String>,
) -> Result<Json<CustomerTwinsDto>, ApiError> {
    let id = record_id(&raw_id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let object = load_by_api_name(&mut tx, CUSTOMER).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Read,
    )?;
    let (_, visibility) = crate::sellium_panel::readable(&mut tx, &principal, CUSTOMER)
        .await?
        .ok_or_else(record_not_found)?;
    tx.find_record(object.id, id, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    let may = |field: &str| field_allowed(&principal.capabilities, &object, field, Action::Read);
    let fields = TwinFields {
        email: may(EMAIL),
        phone: may("phone"),
        identification: may("identificacion"),
    };
    let items = tx
        .record_twins(object.id, id, fields, visibility)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|t| CustomerTwinDto {
            id: t.id.to_string(),
            name: t.name,
            matches: t.matches,
            values: t.values,
        })
        .collect();
    Ok(Json(CustomerTwinsDto { items }))
}

/// What a write of `data` must satisfy. `before` is what the record holds (`None`: every value in
/// `data` is being taken, as on create or restore).
pub(crate) async fn check_record(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    before: Option<&Map<String, Value>>,
    data: &Map<String, Value>,
    except: Option<Uuid>,
) -> Result<(), ApiError> {
    if !object.is_system {
        return Ok(());
    }
    let written = |key: &str| {
        let value = data.get(key).and_then(Value::as_str)?.trim();
        let kept = before
            .and_then(|b| b.get(key))
            .and_then(Value::as_str)
            .is_some_and(|old| old.trim().to_lowercase() == value.to_lowercase());
        (!value.is_empty() && !kept).then_some(value)
    };
    match object.api_name.as_str() {
        CUSTOMER => {
            // A changed spelling of a stored address is a write of it too.
            let changed = before.is_none_or(|b| b.get(EMAIL) != data.get(EMAIL));
            let email = data.get(EMAIL).and_then(Value::as_str).map(str::trim);
            match email.filter(|e| changed && !e.is_empty() && !looks_like_email(e)) {
                Some(_) => Err(refused(
                    StatusCode::BAD_REQUEST,
                    "INVALID_EMAIL",
                    EMAIL,
                    "Escribí un correo válido, como nombre@dominio.com.".into(),
                )),
                None => Ok(()),
            }
        }
        PRODUCT => match written(SKU) {
            Some(sku) => check_sku(tx, principal, object, sku, except).await,
            None => Ok(()),
        },
        _ => Ok(()),
    }
}

/// A restored product takes its SKU back only if nobody has it. Its e-mail rule does not apply:
/// an address stored before the rule does not keep a customer in the bin.
pub(crate) async fn check_restore(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    data: &Map<String, Value>,
    id: Uuid,
) -> Result<(), ApiError> {
    let sku = data.get(SKU).and_then(Value::as_str).map(str::trim);
    match sku.filter(|s| !s.is_empty()) {
        Some(sku) if object.is_system && object.api_name == PRODUCT => {
            check_sku(tx, principal, object, sku, Some(id)).await
        }
        _ => Ok(()),
    }
}

pub(crate) fn looks_like_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && domain.split('.').all(|label| !label.is_empty())
        && !value.chars().any(char::is_whitespace)
}

fn refused(status: StatusCode, code: &'static str, key: &str, detail: String) -> ApiError {
    let mut err = ApiError::new(status, code, detail.clone());
    err.errors = vec![FieldError {
        pointer: format!("/data/{key}"),
        detail,
    }];
    err
}

/// 409 `DUPLICATE_SKU`, naming the holder only to someone who may read it.
async fn check_sku(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    sku: &str,
    except: Option<Uuid>,
) -> Result<(), ApiError> {
    let Some(holder) = tx
        .lock_sku_holder(object.id, sku, except)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(());
    };
    let mut name = None;
    if let Some((_, visibility)) = crate::sellium_panel::readable(tx, principal, PRODUCT).await? {
        name = tx
            .find_record(object.id, holder, visibility, false, false)
            .await
            .map_err(|e| internal(&e))?
            .and_then(|r| {
                r.data()
                    .get(ALWAYS_READABLE)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
    }
    let who = match name {
        Some(name) => format!("el producto «{name}»"),
        None => "otro producto".into(),
    };
    Err(refused(
        StatusCode::CONFLICT,
        "DUPLICATE_SKU",
        SKU,
        format!("El SKU «{sku}» ya lo tiene {who}."),
    ))
}

#[cfg(test)]
mod tests {
    use super::looks_like_email;

    #[test]
    fn an_email_needs_one_at_a_name_and_a_dotted_domain() {
        for good in ["a@b.co", "A.b+1@sub.example.com.ar", "ñandú@ejemplo.com"] {
            assert!(looks_like_email(good), "{good}");
        }
        for bad in [
            "", "abc", "a@b", "@b.co", "a@.co", "a@b.", "a@b..co", "a b@c.co", "a@b@c.co",
        ] {
            assert!(!looks_like_email(bad), "{bad}");
        }
    }
}
