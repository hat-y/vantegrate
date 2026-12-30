//! Laboratorio → Casos (L4a, S13-S19): the documents an agent is measured with. A case keeps its
//! own copy of the file, what should be read from it and, when known, what a model read; the group
//! («Para mejorar» / «Reservados») belongs to its supplier.
//!
//! The files uploaded to be read and reviewed are in `agent_lab_reviews`.
//!
//! Gate: `tool.agent-lab:execute` and the Arconte module; bringing a document of Arconte also asks
//! to read it and all its fields. Every write takes the company's lock and reads the grant again.
//! The audit names the fields that changed, never their values.

use std::collections::{BTreeMap, HashSet};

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
use vantegrate_core_store::arconte_documents::{ArconteLineRow, like_pattern};
use vantegrate_core_store::lab_cases::{LabCaseData, LabCaseRow, NewLabCase};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::stored_objects::NewStoredObject;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::{
    LabCaseActionDto, LabCaseCandidateDto, LabCaseCandidatesDto, LabCaseCreateRequest,
    LabCaseDetailDto, LabCaseDto, LabCaseFieldDto, LabCaseFromDocumentsRequest,
    LabCaseFromDocumentsResponse, LabCaseGroup, LabCaseGroupRequest, LabCaseIdsRequest,
    LabCaseListDto, LabCaseOrigin, LabCasePatchRequest, LabCaseReading, LabCaseSkippedDto,
    LabCaseValue, LabFiscalCodeDto, MAX_LAB_CASE_DOCUMENTS, MAX_LAB_CASES,
};
use vantegrate_core_types::arconte::{MAX_MODEL_CHARS, PROCESS_BODY_LIMIT};
use vantegrate_core_types::arconte_documents::{
    ArconteDocumentLine, ArconteReadField, FIELD_KEYS, UPLOAD_CONTENT_TYPES, UPLOAD_MAX_BYTES,
};
use vantegrate_core_types::grants::{
    Action, CapabilitySet, ResourceType, TOOL_AGENT_LAB, TOOL_AGENT_LAB_RUN,
};
use vantegrate_core_types::modules::ARCONTE;

use crate::app::AppState;
use crate::arconte::iso;
use crate::arconte_documents::{
    Cap, canonical_decimal, field_value, final_values, line_dto, parse_lines, require,
    require_all_fields_readable, unique_key_of,
};
use crate::arconte_intake::{clean_name, delete_quietly, judge, sniff};
use crate::arconte_reading::format_tax_id;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::fiscal_code;
use crate::permission_sets::{begin, internal};
use crate::sellium_import::columns::normalize;
use crate::validation::Fields;

/// Its size is raised in `hardening`.
pub(crate) const PATH: &str = "/api/v1/admin/lab/cases";
/// Its wait is raised in `hardening`.
pub(crate) const FROM_DOCUMENTS_PATH: &str = "/api/v1/admin/lab/cases/from-documents";

/// The longest value of a reading that is kept.
const MAX_READ_CHARS: usize = 500;
const LINES: &str = "lines";
const MONEY: [&str; 5] = [
    "netAmount",
    "nonTaxedAmount",
    "vatAmount",
    "perceptionsAmount",
    "totalAmount",
];

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/cases",
            get(list)
                .post(create)
                .layer(DefaultBodyLimit::max(PROCESS_BODY_LIMIT)),
        )
        .route("/cases/documents", get(candidates))
        .route("/cases/from-documents", post(from_documents))
        .route("/cases/group", post(set_group))
        .route("/cases/delete", post(delete))
        .route("/cases/restore", post(restore))
        .route("/cases/{id}", get(read).patch(patch))
        .route("/cases/{id}/file", get(file))
        .route("/cases/{id}/fiscal-code", get(fiscal))
}

pub(crate) fn gate(p: &Principal) -> Result<(), ApiError> {
    p.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    if !p.modules.iter().any(|m| m == ARCONTE) {
        return Err(ApiError::module_not_licensed(ARCONTE));
    }
    Ok(())
}

/// [`gate`] for what calls a model, which also asks the grant that spends.
pub(crate) fn run_gate(p: &Principal) -> Result<(), ApiError> {
    p.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    p.require(ResourceType::Tool, TOOL_AGENT_LAB_RUN, Action::Execute)?;
    gate(p)
}

/// What reading a document of Arconte asks (`ArconteAccess` + read), and all of its fields.
fn require_documents(p: &Principal) -> Result<(), ApiError> {
    p.require(ResourceType::App, ARCONTE, Action::Visible)?;
    if !crate::navigation::app_visible(p, ARCONTE) {
        return Err(ApiError::forbidden("No tenés acceso a Arconte"));
    }
    require(p, Cap::Read)?;
    require_all_fields_readable(p)
}

/// The company's turn to write its cases, with the grant read again inside it.
pub(crate) async fn writing(tx: &mut TenantTx, principal: &Principal) -> Result<(), ApiError> {
    held(tx, principal).await.map(|_| ())
}

/// [`writing`] for a write that makes a model be called.
pub(crate) async fn running(tx: &mut TenantTx, principal: &Principal) -> Result<(), ApiError> {
    if held(tx, principal)
        .await?
        .allows(ResourceType::Tool, TOOL_AGENT_LAB_RUN, Action::Execute)
    {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "No tenés permiso para probar modelos en el Laboratorio",
        ))
    }
}

async fn held(tx: &mut TenantTx, principal: &Principal) -> Result<CapabilitySet, ApiError> {
    tx.lock_lab_cases().await.map_err(|e| internal(&e))?;
    let held = tx
        .effective_capabilities(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    if held.allows(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute) {
        Ok(held)
    } else {
        Err(ApiError::forbidden(
            "No tenés permiso para cambiar los casos del Laboratorio",
        ))
    }
}

pub(crate) fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, code::NOT_FOUND, "El caso no existe.")
}

fn invalid(errors: Vec<FieldError>) -> ApiError {
    let mut e = ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        code::VALIDATION_ERROR,
        "Revisá los datos ingresados",
    );
    e.errors = errors;
    e
}

pub(crate) fn refuse(pointer: &str, detail: &str) -> ApiError {
    invalid(vec![FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }])
}

pub(crate) fn finish(f: Fields) -> Result<(), ApiError> {
    f.finish().map_err(|e| invalid(e.errors))
}

pub(crate) fn duplicate() -> ApiError {
    ApiError::conflict(
        code::LAB_CASE_DUPLICATE,
        "Ya hay un caso con este mismo archivo.",
    )
}

pub(crate) fn full() -> ApiError {
    ApiError::conflict(
        code::LAB_CASES_FULL,
        "Se llegó al máximo de 500 casos. Eliminá los que no uses.",
    )
}

/// 409 when this file cannot become one more case.
pub(crate) async fn ensure_room(tx: &mut TenantTx, sha256: &str) -> Result<(), ApiError> {
    if tx
        .lab_file_is_a_case(sha256)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(duplicate());
    }
    if tx.live_lab_case_count().await.map_err(|e| internal(&e))? >= MAX_LAB_CASES {
        return Err(full());
    }
    Ok(())
}

// ── Values ─────────────────────────────────────────────────────────────────────────────────────

/// What a document should give: every field of Arconte but the lines, which go apart.
pub(crate) type Values = BTreeMap<String, Option<String>>;

pub(crate) fn names() -> impl Iterator<Item = &'static str> {
    FIELD_KEYS.into_iter().filter(|f| *f != LINES)
}

fn get_value<'a>(values: &'a Values, field: &str) -> Option<&'a str> {
    values.get(field).and_then(Option::as_deref)
}

/// The values a person wrote, checked; problems are recorded at `/fields/<field>`.
pub(crate) fn checked(list: &[LabCaseValue], f: &mut Fields) -> Values {
    let mut out = Values::new();
    for item in list {
        let pointer = format!("/fields/{}", item.field);
        if out.contains_key(&item.field) {
            f.reject(&pointer, "Ese dato está repetido.");
        } else if let Some(value) = field_value(&item.field, item.value.as_deref(), &pointer, f) {
            out.insert(item.field.clone(), value);
        }
    }
    out
}

/// A CUIT is written as Arconte writes it, unless the supplier is from abroad.
pub(crate) fn format_tax_ids(values: &mut Values) {
    let foreign = get_value(values, "supplierForeign") == Some("true");
    for (field, keep) in [("supplierTaxId", foreign), ("buyerTaxId", false)] {
        if !keep && let Some(Some(value)) = values.get_mut(field) {
            *value = format_tax_id(value);
        }
    }
}

pub(crate) fn checked_lines(
    lines: &[ArconteDocumentLine],
    f: &mut Fields,
) -> Vec<ArconteDocumentLine> {
    let mut json = serde_json::to_value(lines).unwrap_or_default();
    for line in json.as_array_mut().into_iter().flatten() {
        if let Some(members) = line.as_object_mut() {
            members.remove("lineNumber");
        }
    }
    parse_lines(&json, f)
        .unwrap_or_default()
        .into_iter()
        .map(line_dto)
        .collect()
}

fn checked_reading(reading: LabCaseReading) -> Result<LabCaseReading, ApiError> {
    let bad = || {
        refuse(
            "/reading",
            "La lectura no es válida. Volvé a probar el documento.",
        )
    };
    let model = reading.model.trim().to_string();
    let text = |s: &str, max: usize| !s.contains('\0') && s.chars().count() <= max;
    let mut seen = HashSet::new();
    let fields_ok = reading.fields.iter().all(|f| {
        names().any(|n| n == f.field)
            && seen.insert(f.field.as_str())
            && text(&f.value, MAX_READ_CHARS)
    });
    if model.is_empty() || !text(&model, MAX_MODEL_CHARS) || !fields_ok {
        return Err(bad());
    }
    let mut problems = Fields::new();
    let lines = checked_lines(&reading.lines, &mut problems);
    if !problems.is_empty() {
        return Err(bad());
    }
    Ok(LabCaseReading {
        model,
        fields: reading.fields,
        lines,
    })
}

/// A value in the form two writings of the same datum share.
pub(crate) fn comparable(field: &str, value: Option<&str>) -> Option<String> {
    let value = value.map(str::trim).filter(|v| !v.is_empty());
    if field == "supplierForeign" {
        return Some((value == Some("true")).to_string());
    }
    value.map(|v| match field {
        f if MONEY.contains(&f) => canonical_decimal(v),
        "supplierTaxId" | "buyerTaxId" => digits(v).unwrap_or_else(|| v.to_string()),
        "letter" | "currency" => v.to_uppercase(),
        _ => v.to_string(),
    })
}

fn same_lines(a: &[ArconteDocumentLine], b: &[ArconteDocumentLine]) -> bool {
    let shape = |l: &ArconteDocumentLine| {
        let num = |v: &Option<String>| v.as_deref().map(canonical_decimal);
        (
            l.code.clone(),
            l.description.clone(),
            num(&l.quantity),
            l.unit.clone(),
            num(&l.unit_price),
            num(&l.vat_rate),
            num(&l.amount),
        )
    };
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| shape(a) == shape(b))
}

fn digits(raw: &str) -> Option<String> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    Some(digits).filter(|d| !d.is_empty())
}

/// Who the supplier of these values is: `(CUIT digits, folded name)`; 422 without either.
fn identity(values: &Values) -> Result<(Option<String>, String), ApiError> {
    let tax = get_value(values, "supplierTaxId").and_then(digits);
    let name = normalize(get_value(values, "supplierName").unwrap_or_default()).replace(' ', "");
    if tax.is_none() && name.is_empty() {
        return Err(refuse(
            "/fields/supplierName",
            "Escribí el nombre del proveedor o su CUIT.",
        ));
    }
    Ok((tax, name))
}

/// Everything of a case that follows from its values, with `supplier_id` still to choose.
pub(crate) fn case_data(
    values: &Values,
    lines: &[ArconteDocumentLine],
    severe: bool,
) -> Result<LabCaseData, ApiError> {
    let (tax_digits, name_key) = identity(values)?;
    let v = |field| get_value(values, field);
    Ok(LabCaseData {
        supplier_id: Uuid::nil(),
        name_key,
        tax_digits,
        invoice_key: unique_key_of(
            v("supplierTaxId"),
            v("supplierForeign") == Some("true"),
            v("supplierName"),
            v("documentType"),
            v("letter"),
            v("pointOfSale"),
            v("documentNumber"),
        ),
        fields: json!(values).to_string(),
        lines: json!(lines).to_string(),
        severe,
    })
}

// ── Suppliers ──────────────────────────────────────────────────────────────────────────────────

fn group_text(group: LabCaseGroup) -> &'static str {
    match group {
        LabCaseGroup::Improve => "improve",
        LabCaseGroup::Reserved => "reserved",
    }
}

/// The group a new supplier enters: the one missing for 2 «Para mejorar» per 3 «Reservados».
fn balancing(improve: i64, reserved: i64) -> &'static str {
    if improve * 3 <= reserved * 2 {
        "improve"
    } else {
        "reserved"
    }
}

/// Where the case `id` goes by its CUIT and name (S16): the supplier of the other live cases that
/// share either; several become one, in «Para mejorar» when their groups differ (what was looked at
/// cannot be reserved). Without any, its own `current` one if it is alone there, else a new one in
/// its group, or balanced for a new case. Also the other live cases whose group changed.
async fn place(
    tx: &mut TenantTx,
    id: Uuid,
    (tax_digits, name_key): (Option<&str>, &str),
    current: Option<&LabCaseRow>,
) -> Result<(Uuid, Vec<Uuid>), ApiError> {
    let found = tx
        .lab_suppliers_matching(id, tax_digits, name_key)
        .await
        .map_err(|e| internal(&e))?;
    let Some((to, first)) = found.first() else {
        let group = match current {
            Some(case) => {
                let there = tx
                    .lab_supplier_cases(case.supplier_id)
                    .await
                    .map_err(|e| internal(&e))?;
                if there.iter().all(|other| *other == id) {
                    return Ok((case.supplier_id, Vec::new()));
                }
                case.case_group.clone()
            }
            None => {
                let (improve, reserved) = tx
                    .lab_invoices_by_group(id)
                    .await
                    .map_err(|e| internal(&e))?;
                balancing(improve, reserved).to_string()
            }
        };
        let new = tx
            .insert_lab_supplier(&group)
            .await
            .map_err(|e| internal(&e))?;
        return Ok((new, Vec::new()));
    };
    let group = if found.iter().all(|(_, group)| group == first) {
        first.as_str()
    } else {
        "improve"
    };
    let mut moved = Vec::new();
    for (supplier, was) in &found {
        if was != group {
            moved.extend(
                tx.lab_supplier_cases(*supplier)
                    .await
                    .map_err(|e| internal(&e))?,
            );
        }
        if supplier != to {
            tx.merge_lab_suppliers(*supplier, *to)
                .await
                .map_err(|e| internal(&e))?;
        }
    }
    tx.set_lab_supplier_group(*to, group)
        .await
        .map_err(|e| internal(&e))?;
    moved.retain(|other| *other != id);
    Ok((*to, moved))
}

/// The cases joined by CUIT or name, one after another; each list is a supplier.
fn joined(cases: &[(Uuid, Option<String>, String)]) -> Vec<Vec<Uuid>> {
    let mut left: Vec<_> = cases.iter().collect();
    let mut suppliers = Vec::new();
    while let Some(first) = left.pop() {
        let mut supplier = vec![first];
        let mut next = 0;
        while let Some((_, tax, name)) = supplier.get(next) {
            let (same, others): (Vec<_>, Vec<_>) = left.into_iter().partition(|(_, t, n)| {
                (tax.is_some() && t == tax) || (!name.is_empty() && n == name)
            });
            supplier.extend(same);
            left = others;
            next += 1;
        }
        suppliers.push(supplier.iter().map(|case| case.0).collect());
    }
    suppliers
}

/// Without the case `gone`, what only it joined are suppliers apart again, all in the group they
/// have (S16).
async fn separate(tx: &mut TenantTx, supplier: Uuid, gone: Uuid) -> Result<(), ApiError> {
    let mut cases = tx
        .lab_supplier_identities(supplier)
        .await
        .map_err(|e| internal(&e))?;
    cases.retain(|case| case.0 != gone);
    for apart in joined(&cases).iter().skip(1) {
        tx.split_lab_supplier(supplier, apart)
            .await
            .map_err(|e| internal(&e))?;
    }
    Ok(())
}

/// Audits the cases whose group followed a write of another one.
async fn audit_moved(tx: &mut TenantTx, actor: Uuid, moved: &[Uuid]) -> Result<(), ApiError> {
    for id in moved {
        audit(tx, actor, "group", *id, None).await?;
    }
    Ok(())
}

pub(crate) fn count(n: usize) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

// ── Rows -> DTO ────────────────────────────────────────────────────────────────────────────────

pub(crate) fn stored<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, ApiError> {
    serde_json::from_str(json).map_err(|e| ApiError::internal(&e))
}

/// What a case says, read from its row.
struct Content {
    values: Values,
    lines: Vec<ArconteDocumentLine>,
    /// What the model read, by field, and its lines; `None` without a known reading.
    read: Option<(BTreeMap<String, String>, Vec<ArconteDocumentLine>)>,
}

impl Content {
    fn of(row: &LabCaseRow) -> Result<Self, ApiError> {
        let read = match (&row.read_fields, &row.read_lines) {
            (Some(fields), Some(lines)) => {
                let fields: Vec<ArconteReadField> = stored(fields)?;
                let by_name = fields.into_iter().map(|f| (f.field, f.value)).collect();
                Some((by_name, stored(lines)?))
            }
            _ => None,
        };
        Ok(Self {
            values: stored(&row.fields)?,
            lines: stored(&row.lines)?,
            read,
        })
    }

    fn corrected(&self) -> Option<i32> {
        let (read, lines) = self.read.as_ref()?;
        let fields = names()
            .filter(|f| {
                comparable(f, get_value(&self.values, f))
                    != comparable(f, read.get(*f).map(String::as_str))
            })
            .count();
        Some(i32::try_from(fields).unwrap_or(i32::MAX) + i32::from(!same_lines(&self.lines, lines)))
    }
}

fn summary(row: &LabCaseRow, content: &Content) -> LabCaseDto {
    let v = |field| get_value(&content.values, field).map(str::to_string);
    LabCaseDto {
        id: row.id.to_string(),
        file_name: row.file_name.clone(),
        supplier_name: v("supplierName"),
        supplier_tax_id: v("supplierTaxId"),
        document_type: v("documentType"),
        letter: v("letter"),
        point_of_sale: v("pointOfSale"),
        document_number: v("documentNumber"),
        issue_date: v("issueDate"),
        currency: v("currency"),
        total_amount: v("totalAmount"),
        group: if row.case_group == "reserved" {
            LabCaseGroup::Reserved
        } else {
            LabCaseGroup::Improve
        },
        severe: row.severe,
        origin: if row.origin == "document" {
            LabCaseOrigin::Document
        } else {
            LabCaseOrigin::Upload
        },
        copies: i32::try_from(row.copies).unwrap_or(i32::MAX),
        corrected: content.corrected(),
        created_at: iso(row.created_at),
        deleted_at: row.deleted_at.map(iso),
    }
}

fn detail_dto(row: &LabCaseRow) -> Result<LabCaseDetailDto, ApiError> {
    let content = Content::of(row)?;
    let fields = names()
        .map(|field| LabCaseFieldDto {
            field: field.to_string(),
            value: get_value(&content.values, field).map(str::to_string),
            read: content
                .read
                .as_ref()
                .and_then(|(read, _)| read.get(field).cloned()),
        })
        .collect();
    Ok(LabCaseDetailDto {
        summary: summary(row, &content),
        content_type: row.content_type.clone(),
        fields,
        read_model: row.read_model.clone(),
        read_lines: content.read.map(|(_, lines)| lines).unwrap_or_default(),
        lines: content.lines,
        revision: row.revision,
        also_moved: 0,
    })
}

pub(crate) async fn live_case(tx: &mut TenantTx, id: &str) -> Result<LabCaseRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| not_found())?;
    tx.lab_cases_by_id(&[id])
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .find(|row| row.deleted_at.is_none())
        .ok_or_else(not_found)
}

/// One row of the audit: ids, field names, group and severity, never a value.
async fn audit(
    tx: &mut TenantTx,
    actor: Uuid,
    action: &str,
    id: Uuid,
    fields: Option<&[&str]>,
) -> Result<(), ApiError> {
    let row = live_or_deleted(tx, id).await?;
    let mut after = json!({ "group": row.case_group, "severe": row.severe });
    if let Some(fields) = fields {
        after["fields"] = json!(fields);
    }
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: "laboratory",
        target_type: "case",
        target_key: &id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))
}

async fn live_or_deleted(tx: &mut TenantTx, id: Uuid) -> Result<LabCaseRow, ApiError> {
    tx.lab_cases_by_id(&[id])
        .await
        .map_err(|e| internal(&e))?
        .pop()
        .ok_or_else(not_found)
}

// ── Reads ──────────────────────────────────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
struct ListQuery {
    #[serde(default)]
    deleted: bool,
}

async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<LabCaseListDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let live = tx.lab_cases(false).await.map_err(|e| internal(&e))?;
    let invoices = |group: &str| {
        let found: HashSet<&str> = live
            .iter()
            .filter(|c| c.case_group == group)
            .map(|c| c.invoice.as_str())
            .collect();
        i32::try_from(found.len()).unwrap_or(i32::MAX)
    };
    let (improve_invoices, reserved_invoices) = (invoices("improve"), invoices("reserved"));
    let shown = if query.deleted {
        tx.lab_cases(true).await.map_err(|e| internal(&e))?
    } else {
        live
    };
    let cases = shown
        .iter()
        .map(|row| Content::of(row).map(|content| summary(row, &content)))
        .collect::<Result<_, _>>()?;
    let (reading, to_review) = crate::agent_lab_reviews::waiting(&mut tx).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(LabCaseListDto {
        reading,
        to_review,
        cases,
        improve_invoices,
        reserved_invoices,
    }))
}

async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabCaseDetailDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = live_case(&mut tx, &id).await?;
    Ok(Json(detail_dto(&row)?))
}

/// The stored copy `object_id`. Takes the transaction to end it before the storage is asked.
pub(crate) async fn stored_file(
    state: &AppState,
    principal: &Principal,
    mut tx: TenantTx,
    object_id: Uuid,
) -> Result<Vec<u8>, ApiError> {
    let object = tx
        .find_stored_object(object_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    drop(tx);
    let scope = Scope::new(principal.tenant.id(), ARCONTE).map_err(|e| ApiError::internal(&e))?;
    let key = ObjectKey::parse(&object.object_key).map_err(|e| ApiError::internal(&e))?;
    Ok(state.storage.get(&scope, &key).await?.bytes)
}

pub(crate) fn file_response(content_type: String, bytes: Vec<u8>) -> Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CONTENT_DISPOSITION, "inline".to_string()),
        ],
        bytes,
    )
        .into_response()
}

async fn file(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = live_case(&mut tx, &id).await?;
    let bytes = stored_file(&state, &principal, tx, row.object_id).await?;
    Ok(file_response(row.content_type, bytes))
}

async fn fiscal(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabFiscalCodeDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = live_case(&mut tx, &id).await?;
    let bytes = stored_file(&state, &principal, tx, row.object_id).await?;
    Ok(Json(fiscal_code::read(&bytes, &row.content_type).await))
}

#[derive(serde::Deserialize)]
struct SearchQuery {
    #[serde(default)]
    q: String,
}

async fn candidates(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<SearchQuery>,
) -> Result<Json<LabCaseCandidatesDto>, ApiError> {
    gate(&principal)?;
    require_documents(&principal)?;
    let q = query.q.replace('\0', "");
    let like = like_pattern(q.trim());
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx
        .lab_case_candidates(&like)
        .await
        .map_err(|e| internal(&e))?;
    let documents = rows
        .into_iter()
        .map(|r| LabCaseCandidateDto {
            id: r.id.to_string(),
            file_name: r.file_name.unwrap_or_default(),
            supplier_name: r.supplier_name,
            document_type: r.document_type,
            letter: r.letter,
            point_of_sale: r.point_of_sale,
            document_number: r.document_number,
            issue_date: r.issue_date.map(|d| d.format("%Y-%m-%d").to_string()),
            currency: r.currency,
            total_amount: r.total_amount,
        })
        .collect();
    Ok(Json(LabCaseCandidatesDto { documents }))
}

// ── Writes ─────────────────────────────────────────────────────────────────────────────────────

/// A case about to be kept, already checked.
struct Draft {
    file_name: String,
    content_type: &'static str,
    bytes: Vec<u8>,
    values: Values,
    lines: Vec<ArconteDocumentLine>,
    reading: Option<LabCaseReading>,
    severe: bool,
    /// The document of Arconte it comes from.
    document: Option<Uuid>,
}

/// A case that was kept, and the other cases whose group followed it.
pub(crate) struct Kept {
    pub case: LabCaseDetailDto,
    moved: Vec<Uuid>,
}

/// The one way a case is born: placed with its supplier, stored and audited. The caller holds the
/// company's lock and commits.
pub(crate) async fn add_case(
    tx: &mut TenantTx,
    new: &NewLabCase<'_>,
    data: &mut LabCaseData,
    values: &Values,
    lines: &[ArconteDocumentLine],
) -> Result<Kept, ApiError> {
    let identity = (data.tax_digits.as_deref(), data.name_key.as_str());
    let (supplier, moved) = place(tx, new.id, identity, None).await?;
    data.supplier_id = supplier;
    tx.insert_lab_case(new, data)
        .await
        .map_err(|e| internal(&e))?;
    let mut written: Vec<&str> = names().filter(|f| get_value(values, f).is_some()).collect();
    if !lines.is_empty() {
        written.push(LINES);
    }
    audit(tx, new.actor, "create", new.id, Some(&written)).await?;
    audit_moved(tx, new.actor, &moved).await?;
    let mut case = detail_dto(&live_or_deleted(tx, new.id).await?)?;
    case.also_moved = count(moved.len());
    Ok(Kept { case, moved })
}

/// Stores the file and the case on a task of its own: a request that is dropped (the client left,
/// or it took too long) must not leave the file without its row.
async fn keep(state: &AppState, principal: &Principal, draft: Draft) -> Result<Kept, ApiError> {
    let (state, principal) = (state.clone(), principal.clone());
    tokio::spawn(async move { store(&state, &principal, draft).await })
        .await
        .map_err(|e| ApiError::internal(&e))?
}

/// The file goes up before the company's lock is taken, and is removed when the case is not kept.
async fn store(state: &AppState, principal: &Principal, draft: Draft) -> Result<Kept, ApiError> {
    let mut data = case_data(&draft.values, &draft.lines, draft.severe)?;
    let sha256 = format!("{:x}", Sha256::digest(&draft.bytes));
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
        .put_at(&scope, &key, &policy, draft.content_type, &draft.bytes)
        .await;
    if let Err(e) = put {
        // A client-side timeout can leave the object stored: remove it by its key.
        delete_quietly(&state.storage, &scope, &key).await;
        return Err(e.into());
    }

    let actor = principal.user.id;
    let mut committing = false;
    let kept = async {
        let mut tx = begin(state, &principal.tenant).await?;
        writing(&mut tx, principal).await?;
        ensure_room(&mut tx, &sha256).await?;
        let object_key = key.to_string();
        let size = i64::try_from(draft.bytes.len()).map_err(|e| ApiError::internal(&e))?;
        let object = tx
            .record_stored_object(&NewStoredObject {
                module_key: ARCONTE,
                object_key: &object_key,
                content_type: draft.content_type,
                size_bytes: size,
                sha256: &sha256,
                created_by: Some(actor),
            })
            .await
            .map_err(|e| internal(&e))?;
        let reading = draft.reading.as_ref();
        let read_fields = reading.map(|r| json!(r.fields).to_string());
        let read_lines = reading.map(|r| json!(r.lines).to_string());
        let new = NewLabCase {
            id: new_id(),
            object_id: object.id,
            file_name: &draft.file_name,
            content_type: draft.content_type,
            size_bytes: size,
            sha256: &sha256,
            origin: if draft.document.is_some() {
                "document"
            } else {
                "upload"
            },
            source_document_id: draft.document,
            read_model: reading.map(|r| r.model.as_str()),
            read_fields: read_fields.as_deref(),
            read_lines: read_lines.as_deref(),
            actor,
        };
        let added = add_case(&mut tx, &new, &mut data, &draft.values, &draft.lines).await?;
        committing = true;
        tx.commit().await.map_err(|e| internal(&e))?;
        Ok::<_, ApiError>(added)
    }
    .await;
    if kept.is_err() {
        if committing {
            // The database may have applied it: a file too many is better than a case without one.
            tracing::warn!(event = "lab.case.commit_unknown", object_key = %key);
        } else {
            delete_quietly(&state.storage, &scope, &key).await;
        }
    }
    kept
}

/// The zero-width and direction characters, which hide or reorder text.
pub(crate) fn is_hidden(c: char) -> bool {
    matches!(c,
        '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// [`clean_name`] of what is seen.
pub(crate) fn lab_file_name(raw: &str) -> String {
    clean_name(&raw.chars().filter(|c| !is_hidden(*c)).collect::<String>())
}

async fn create(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabCaseDetailDto>), ApiError> {
    gate(&principal)?;
    let req: LabCaseCreateRequest = parse_json(&body)?;
    drop(body);
    let file_name = lab_file_name(&req.file_name);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&req.base64)
        .map_err(|_| refuse("/base64", "Subí un PDF o una imagen JPG, PNG o WebP."))?;
    let content_type =
        judge(&file_name, &bytes).map_err(|(_, reason)| refuse("/base64", &reason))?;
    let mut problems = Fields::new();
    let mut values = checked(&req.fields, &mut problems);
    let lines = checked_lines(&req.lines, &mut problems);
    finish(problems)?;
    format_tax_ids(&mut values);
    for field in names() {
        values.entry(field.to_string()).or_default();
    }
    let reading = req.reading.map(checked_reading).transpose()?;
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    let draft = Draft {
        file_name,
        content_type,
        bytes,
        values,
        lines,
        reading,
        severe: req.severe,
        document: None,
    };
    let kept = keep(&state, &principal, draft).await?;
    Ok((StatusCode::CREATED, Json(kept.case)))
}

/// Copies one approved document: its final values are what should be read, its first reading what
/// was read. `Err` carries why it did not become a case. The document is only read.
async fn bring(
    state: &AppState,
    principal: &Principal,
    id: &str,
    severe: bool,
) -> Result<Kept, ApiError> {
    let skip = |why: &str| ApiError::conflict(code::CONFLICT, why.to_string());
    let gone = || skip("No se encontró el documento.");
    let id = Uuid::parse_str(id).map_err(|_| gone())?;
    let mut tx = begin(state, &principal.tenant).await?;
    let row = tx
        .find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(gone)?;
    if !matches!(row.status.as_str(), "approved" | "exported") {
        return Err(skip("El documento no está aprobado."));
    }
    let no_file = || skip("No se encontró el archivo del documento.");
    let stored_file = tx
        .arconte_document_file(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(gone)?;
    let key = stored_file.storage_key.ok_or_else(no_file)?;
    let lines: Vec<ArconteLineRow> = tx
        .arconte_document_lines(id)
        .await
        .map_err(|e| internal(&e))?;
    let first = tx
        .arconte_readings(id)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .find(|r| r.kind == "first");
    drop(tx);
    let reading = match first {
        Some(r) => Some(LabCaseReading {
            model: r.model,
            fields: stored(&r.fields)?,
            lines: stored(&r.lines)?,
        }),
        None => None,
    };
    let scope = Scope::new(principal.tenant.id(), ARCONTE).map_err(|e| ApiError::internal(&e))?;
    let key = ObjectKey::parse(&key).map_err(|e| ApiError::internal(&e))?;
    let not_copied = || skip("No se pudo copiar el archivo del documento. Probá de nuevo.");
    let found = state.storage.get(&scope, &key).await.map_err(|e| match e {
        StorageError::NotFound => no_file(),
        other => {
            tracing::warn!(error = %other, event = "lab.case.copy", document = %id);
            not_copied()
        }
    })?;
    let bytes = found.bytes.to_vec();
    let content_type = sniff(&bytes).ok_or_else(not_copied)?;
    let values = final_values(&row)
        .into_iter()
        .map(|(f, v)| (f.to_string(), v.filter(|v| !v.is_empty())))
        .collect();
    let draft = Draft {
        file_name: lab_file_name(row.file_name.as_deref().unwrap_or_default()),
        content_type,
        bytes,
        values,
        lines: lines.into_iter().map(line_dto).collect(),
        reading,
        severe,
        document: Some(id),
    };
    keep(state, principal, draft).await
}

async fn from_documents(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabCaseFromDocumentsResponse>, ApiError> {
    gate(&principal)?;
    require_documents(&principal)?;
    let req: LabCaseFromDocumentsRequest = parse_json(&body)?;
    let asked = req.document_ids.len();
    if asked == 0 || asked > MAX_LAB_CASE_DOCUMENTS {
        return Err(refuse("/documentIds", "Elegí entre 1 y 20 documentos."));
    }
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    let mut seen = HashSet::new();
    let (mut created, mut skipped) = (HashSet::new(), Vec::new());
    let mut moved = HashSet::new();
    for document_id in req.document_ids {
        if !seen.insert(document_id.clone()) {
            continue;
        }
        match bring(&state, &principal, &document_id, req.severe).await {
            Ok(kept) => {
                created.insert(kept.case.summary.id);
                moved.extend(kept.moved);
            }
            // The grant was taken away: nothing else may be kept.
            Err(e) if e.status == StatusCode::FORBIDDEN => return Err(e),
            Err(e) => {
                let reason = match e.errors.first() {
                    Some(problem) => problem.detail.clone(),
                    None if e.status == StatusCode::CONFLICT => e.detail.clone(),
                    None => {
                        tracing::warn!(event = "lab.case.bring", document_id, code = %e.code);
                        "No se pudo copiar el documento. Probá de nuevo.".to_string()
                    }
                };
                skipped.push(LabCaseSkippedDto {
                    document_id,
                    reason,
                });
            }
        }
    }
    // Only the cases that were there before this request.
    let also_moved = moved
        .iter()
        .filter(|id| !created.contains(&id.to_string()))
        .count();
    Ok(Json(LabCaseFromDocumentsResponse {
        created: count(created.len()),
        skipped,
        also_moved: count(also_moved),
    }))
}

async fn patch(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<LabCaseDetailDto>, ApiError> {
    gate(&principal)?;
    let req: LabCasePatchRequest = parse_json(&body)?;
    let mut problems = Fields::new();
    let edits = req.fields.as_deref().map(|f| checked(f, &mut problems));
    let lines = req
        .lines
        .as_deref()
        .map(|l| checked_lines(l, &mut problems));
    finish(problems)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
    let row = live_case(&mut tx, &id).await?;
    if row.revision != req.revision {
        return Err(ApiError::conflict(
            code::LAB_CASE_CHANGED,
            "Alguien cambió este caso mientras lo mirabas. Volvé a abrirlo.",
        ));
    }
    let before = Content::of(&row)?;
    let mut values = before.values.clone();
    values.extend(edits.unwrap_or_default());
    format_tax_ids(&mut values);
    let lines = lines.unwrap_or_else(|| before.lines.clone());
    let mut changed: Vec<&str> = names()
        .filter(|f| get_value(&values, f) != get_value(&before.values, f))
        .collect();
    if lines != before.lines {
        changed.push(LINES);
    }
    let severe = req.severe.unwrap_or(row.severe);
    if changed.is_empty() && severe == row.severe {
        return Ok(Json(detail_dto(&row)?));
    }
    let mut data = case_data(&values, &lines, severe)?;
    let identity = (data.tax_digits.as_deref(), data.name_key.as_str());
    let (supplier, moved) = if identity == (row.tax_digits.as_deref(), row.name_key.as_str()) {
        (row.supplier_id, Vec::new())
    } else {
        // First, so that a group it joins cannot move the ones it leaves behind.
        separate(&mut tx, row.supplier_id, row.id).await?;
        place(&mut tx, row.id, identity, Some(&row)).await?
    };
    data.supplier_id = supplier;
    tx.update_lab_case(row.id, &data, actor)
        .await
        .map_err(|e| internal(&e))?;
    if severe != row.severe {
        changed.push("severe");
    }
    audit(&mut tx, actor, "update", row.id, Some(&changed)).await?;
    audit_moved(&mut tx, actor, &moved).await?;
    let mut out = detail_dto(&live_or_deleted(&mut tx, row.id).await?)?;
    out.also_moved = count(moved.len());
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// Ids that are none are simply not counted.
pub(crate) fn case_ids(raw: &[String]) -> Vec<Uuid> {
    raw.iter()
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect()
}

pub(crate) fn done(changed: usize, also_changed: usize) -> Json<LabCaseActionDto> {
    Json(LabCaseActionDto {
        changed: count(changed),
        also_changed: count(also_changed),
    })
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
        .lab_cases_by_id(&case_ids(&req.ids))
        .await
        .map_err(|e| internal(&e))?;
    let mut changed = 0;
    for row in rows.iter().filter(|r| r.deleted_at.is_none()) {
        tx.set_lab_case_deleted(row.id, true, actor)
            .await
            .map_err(|e| internal(&e))?;
        audit(&mut tx, actor, "delete", row.id, None).await?;
        changed += 1;
        // Read again: the one before it may have separated its supplier.
        let supplier = live_or_deleted(&mut tx, row.id).await?.supplier_id;
        separate(&mut tx, supplier, row.id).await?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(done(changed, 0))
}

/// A deleted case whose file is a live case again stays deleted; when that is all there was to
/// restore, it is said.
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
        .lab_cases_by_id(&case_ids(&req.ids))
        .await
        .map_err(|e| internal(&e))?;
    let (mut back, mut files, mut repeated) = (Vec::new(), HashSet::new(), false);
    for row in rows.iter().filter(|r| r.deleted_at.is_some()) {
        let taken = tx
            .lab_file_is_a_case(&row.sha256)
            .await
            .map_err(|e| internal(&e))?;
        if !taken && files.insert(row.sha256.as_str()) {
            back.push(row.id);
        } else {
            repeated = true;
        }
    }
    if back.is_empty() && repeated {
        return Err(duplicate());
    }
    let live = tx.live_lab_case_count().await.map_err(|e| internal(&e))?;
    if !back.is_empty() && live + i64::try_from(back.len()).unwrap_or(i64::MAX) > MAX_LAB_CASES {
        return Err(full());
    }
    let mut moved = HashSet::new();
    for id in &back {
        // Placed again, against the cases that are live by now.
        let row = live_or_deleted(&mut tx, *id).await?;
        let identity = (row.tax_digits.as_deref(), row.name_key.as_str());
        let (supplier, followed) = place(&mut tx, row.id, identity, Some(&row)).await?;
        tx.set_lab_case_supplier(row.id, supplier)
            .await
            .map_err(|e| internal(&e))?;
        tx.set_lab_case_deleted(row.id, false, actor)
            .await
            .map_err(|e| internal(&e))?;
        audit(&mut tx, actor, "restore", row.id, None).await?;
        audit_moved(&mut tx, actor, &followed).await?;
        moved.extend(followed);
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    moved.retain(|id| !back.contains(id));
    Ok(done(back.len(), moved.len()))
}

async fn set_group(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabCaseActionDto>, ApiError> {
    gate(&principal)?;
    let req: LabCaseGroupRequest = parse_json(&body)?;
    let group = group_text(req.group);
    let actor = principal.user.id;
    let ids = case_ids(&req.ids);
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
    let rows = tx.lab_cases_by_id(&ids).await.map_err(|e| internal(&e))?;
    let suppliers: std::collections::BTreeSet<Uuid> = rows
        .iter()
        .filter(|r| r.deleted_at.is_none() && r.case_group != group)
        .map(|r| r.supplier_id)
        .collect();
    let (mut changed, mut also) = (0, 0);
    for key in suppliers {
        tx.set_lab_supplier_group(key, group)
            .await
            .map_err(|e| internal(&e))?;
        for id in tx.lab_supplier_cases(key).await.map_err(|e| internal(&e))? {
            if ids.contains(&id) {
                changed += 1;
            } else {
                also += 1;
            }
            audit(&mut tx, actor, "group", id, None).await?;
        }
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(done(changed, also))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_supplier_enters_the_group_missing_for_two_to_three() {
        let mut counts = (0, 0);
        let got: Vec<_> = (0..10)
            .map(|_| {
                let group = balancing(counts.0, counts.1);
                if group == "improve" {
                    counts.0 += 1;
                } else {
                    counts.1 += 1;
                }
                group
            })
            .collect();
        assert_eq!(counts, (4, 6), "{got:?}");
    }
}
