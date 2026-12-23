//! What the standard fields of an order do (S16), in the one write path of every door: what a new
//! order starts with, where its delivery address comes from and the reason of a cancellation.
//! Only the platform's fields (`is_standard`) take part: a tenant's own field of the same name is
//! just a field.

use serde_json::{Map, Value};
use vantegrate_core_metadata::field_types::validate_value;
use vantegrate_core_metadata::records::RecordField;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::capability::Principal;
use crate::custom_objects::parse_id;
use crate::error::ApiError;
use crate::permission_sets::internal;
use crate::records::field_allowed;

pub(crate) const CANCEL_REASON: &str = "cancelReason";
const PAYMENT_STATUS: &str = "paymentStatus";
const ORIGIN: &str = "origin";
const METHOD: &str = "deliveryMethod";
const ADDRESS: &str = "deliveryAddress";
const DELIVERY: &str = "Envío";
const CLIENT_ADDRESS: &str = "direccion";

pub(crate) fn standard<'a>(fields: &'a [RecordField], key: &str) -> Option<&'a RecordField> {
    fields.iter().find(|f| f.is_standard && f.key() == key)
}

fn blank(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(_) => false,
    }
}

/// The value is one the standard field takes (an administrator may have trimmed its options).
fn takes(field: &RecordField, value: &Value) -> bool {
    validate_value(field.kind, &field.config, false, value).is_ok()
}

/// What a new order starts with, over what was written: the payment status of its field's default,
/// the origin of the chat it was born in (`channel`) and the delivery address.
pub(crate) async fn on_create(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[RecordField],
    data: &mut Map<String, Value>,
    channel: Option<&str>,
) -> Result<(), ApiError> {
    if let Some(field) = standard(fields, PAYMENT_STATUS)
        && !field.default_value.is_null()
        && !data.contains_key(PAYMENT_STATUS)
    {
        data.insert(PAYMENT_STATUS.into(), field.default_value.clone());
    }
    if let Some(field) = standard(fields, ORIGIN)
        && blank(data.get(ORIGIN))
        && let Some(origin) = channel.and_then(origin_of)
    {
        let origin = Value::String(origin.into());
        if takes(field, &origin) {
            data.insert(ORIGIN.into(), origin);
        }
    }
    delivery_address(tx, principal, fields, data).await?;
    Ok(())
}

/// The origin a chat channel is; none for a channel without one.
fn origin_of(channel: &str) -> Option<&'static str> {
    Some(match channel.trim().to_lowercase().as_str() {
        "whatsapp" => "WhatsApp",
        "instagram" => "Instagram",
        "web" => "Web",
        "email" | "correo" => "Correo",
        _ => return None,
    })
}

/// A change that turns the order into a delivery takes the client's address too. Returns the key
/// written, if any.
pub(crate) async fn on_update(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[RecordField],
    before: &Map<String, Value>,
    after: &mut Map<String, Value>,
) -> Result<Option<String>, ApiError> {
    if before.get(METHOD) == after.get(METHOD) {
        return Ok(None);
    }
    let written = delivery_address(tx, principal, fields, after).await?;
    Ok(written.then(|| ADDRESS.to_string()))
}

/// A delivery without an address takes the client's, only when the person may read that field
/// of that client: the object, the record and the field.
async fn delivery_address(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[RecordField],
    data: &mut Map<String, Value>,
) -> Result<bool, ApiError> {
    let (Some(_), Some(field)) = (standard(fields, METHOD), standard(fields, ADDRESS)) else {
        return Ok(false);
    };
    if data.get(METHOD).and_then(Value::as_str) != Some(DELIVERY) || !blank(data.get(ADDRESS)) {
        return Ok(false);
    }
    let Some(id) = data
        .get("customerId")
        .and_then(Value::as_str)
        .and_then(parse_id)
    else {
        return Ok(false);
    };
    let Some(client) = tx
        .find_object_by_api_name("Customer")
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(false);
    };
    if !client.is_active
        || !crate::records::may_read(principal, &client)
        || !field_allowed(
            &principal.capabilities,
            &client,
            CLIENT_ADDRESS,
            Action::Read,
        )
    {
        return Ok(false);
    }
    let client_fields = tx
        .record_fields(client.id)
        .await
        .map_err(|e| internal(&e))?;
    if standard(&client_fields, CLIENT_ADDRESS).is_none() {
        return Ok(false);
    }
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &client,
        AccessMode::Read,
    );
    let row = tx
        .find_record(client.id, id, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?;
    let address = row.and_then(|r| r.data().remove(CLIENT_ADDRESS));
    match address.filter(|a| !blank(Some(a)) && takes(field, a)) {
        Some(address) => {
            data.insert(ADDRESS.into(), address);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// The reason of a cancellation, as given to the cancel action: one of the options of the
/// platform's field, which the person may edit.
pub(crate) fn check_reason(
    principal: &Principal,
    object: &vantegrate_core_store::custom_objects::ObjectRow,
    fields: &[RecordField],
    reason: &Value,
) -> Result<(), ApiError> {
    let refused = |detail: String| {
        let mut err = ApiError::bad_request("VALIDATION_ERROR", detail.clone());
        err.errors = vec![FieldError {
            pointer: format!("/{CANCEL_REASON}"),
            detail,
        }];
        err
    };
    let Some(field) = standard(fields, CANCEL_REASON) else {
        return Err(refused(
            "this order takes no cancellation reason".to_string(),
        ));
    };
    if !reason.is_string() {
        return Err(refused("cancelReason must be text".to_string()));
    }
    validate_value(field.kind, &field.config, false, reason).map_err(refused)?;
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Edit,
    )?;
    crate::records::check_writable(
        principal,
        object,
        std::iter::once(CANCEL_REASON.to_string()),
    )
}
