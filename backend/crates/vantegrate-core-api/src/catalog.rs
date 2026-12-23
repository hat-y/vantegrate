//! Public catalog (T44, S2, S31, ADR-0001 D49): `GET /api/products`, `GET /api/products/{slug}`
//! and `GET /api/categories`, at the legacy paths (outside `/api/v1`) because braviktools-front
//! (`catalogo/page.tsx:62-65`, `catalogo/[slug]/page.tsx:60-66`,
//! `FeaturedProductsSectionServer.tsx:35`) and the n8n tooling call them unchanged. Port of
//! braviktools-back `products.routes.ts:13-70`, `catalog/co-public-catalog.ts` and
//! `categories.routes.ts`.
//!
//! No session and no licence: the catalog is core (S31: licences are per module, and Product and
//! Category are builtin objects), and the routes sit behind the same Host tenancy middleware and
//! hardening layer as every route. Only the whitelisted DTO members leave the server (never the
//! raw record `data`, owner, audit or any non-catalog field). Prices are integer cents.

use std::collections::HashMap;
use std::time::Duration;

use axum::extract::{Extension, Path, Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::SecondsFormat;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope};
use vantegrate_core_store::catalog::{CatalogCategoryRow, CatalogProductRow, CatalogQuery};
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::catalog::{
    CATALOG_MEDIA_URL_TTL_SECS, CatalogCategoryDto, CatalogCategoryRefDto, CatalogMediaDto,
    CatalogProductDetailDto, CatalogProductItemDto, CatalogProductPageDto,
};
use vantegrate_core_types::modules;

use crate::app::AppState;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/products", get(list_products))
        .route("/api/products/{slug}", get(product_by_slug))
        .route("/api/categories", get(list_categories))
}

// ── Reading the record data (TS `readField`, `readString`, `slugify`) ──────────────────────────

/// First candidate key PRESENT in the record, even when its value is null or blank (TS
/// `readField`: `key in data`).
fn read_field<'a>(data: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| data.get(*k))
}

fn read_string(data: &Map<String, Value>, keys: &[&str]) -> String {
    match read_field(data, keys) {
        Some(Value::String(s)) => s.trim().to_string(),
        _ => String::new(),
    }
}

fn or_default(value: String, default: &str) -> String {
    if value.is_empty() {
        default.to_string()
    } else {
        value
    }
}

/// Lowercase ASCII for the Latin letters accents are stripped from (TS used NFD + removal of the
/// combining marks); anything else that is not `[a-z0-9]` separates words.
fn fold(ch: char) -> Option<char> {
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    let folded = match lower {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        c => c,
    };
    folded.is_ascii_alphanumeric().then_some(folded)
}

/// TS `slugify` (`sync-product.ts:25`): ASCII words joined by `-`, at most 80 chars, `product`
/// when nothing is left.
pub(crate) fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut pending = false;
    for ch in name.chars() {
        match fold(ch) {
            Some(c) => {
                if pending && !out.is_empty() {
                    out.push('-');
                }
                pending = false;
                out.push(c);
            }
            None => pending = true,
        }
    }
    out.truncate(80);
    if out.is_empty() {
        "product".into()
    } else {
        out
    }
}

/// TS `coercePriceCents`: a non-negative finite number (truncated) or numeric string, else 0.
/// Integers are read exactly; only fractional input goes through `f64`, so cents never drift.
pub(crate) fn price_cents(data: &Map<String, Value>) -> i64 {
    let raw = read_field(data, &["priceCents", "PriceCents", "price", "Price"]);
    let text = match raw {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
        _ => return 0,
    };
    if let Ok(n) = text.parse::<i64>() {
        return n.max(0);
    }
    match text.parse::<f64>() {
        Ok(f) if f.is_finite() && f >= 0.0 => f.trunc() as i64,
        _ => 0,
    }
}

/// TS `coerceStock` for the detail: the inventory row wins, else the record's `stock`.
fn stock_of(data: &Map<String, Value>, row_stock: Option<i32>) -> i32 {
    if let Some(s) = row_stock.filter(|s| *s >= 0) {
        return s;
    }
    let raw = match read_field(data, &["stock", "Stock"]) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    raw.filter(|f| f.is_finite() && *f >= 0.0)
        .map_or(0, |f| f.trunc().min(f64::from(i32::MAX)) as i32)
}

fn trimmed_strings(items: &[Value]) -> Vec<String> {
    items
        .iter()
        .filter_map(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// TS `normalizeImageKeys`: an array of strings, a JSON-encoded array, or a newline/comma list.
pub(crate) fn image_keys(data: &Map<String, Value>) -> Vec<String> {
    match read_field(data, &["imageKeys", "ImageKeys"]) {
        Some(Value::Array(items)) => trimmed_strings(items),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.starts_with('[')
                && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(t)
            {
                return trimmed_strings(&items);
            }
            t.split(['\n', ','])
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(String::from)
                .collect()
        }
        _ => Vec::new(),
    }
}

fn group_thousands(n: i64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

/// TS `formatPriceDisplay` (es-AR): `$450 ARS`, `$450,50 ARS`, `US$32.000 USD`, `32.000 EUR`.
/// Integer arithmetic only.
pub(crate) fn price_display(cents: i64, currency: &str) -> String {
    if cents < 0 {
        return String::new();
    }
    let (major, minor) = (cents / 100, cents % 100);
    let number = if minor == 0 {
        group_thousands(major)
    } else {
        format!("{},{minor:02}", group_thousands(major))
    };
    let symbol = match currency {
        "ARS" => "$",
        "USD" => "US$",
        _ => "",
    };
    let suffix = if currency.is_empty() {
        String::new()
    } else {
        format!(" {currency}")
    };
    format!("{symbol}{number}{suffix}")
}

// ── Mapping ────────────────────────────────────────────────────────────────────────────────────

fn category_ref(row: &CatalogProductRow) -> CatalogCategoryRefDto {
    let data = row.category_data();
    let name = or_default(read_string(&data, &["Name", "name"]), "Category");
    let slug = or_default(read_string(&data, &["slug", "Slug"]), &slugify(&name));
    CatalogCategoryRefDto {
        id: row.category_id.to_string(),
        name,
        slug,
    }
}

fn item(
    row: &CatalogProductRow,
    media: Vec<CatalogMediaDto>,
    default_currency: &str,
) -> CatalogProductItemDto {
    let data = row.data();
    let name = or_default(read_string(&data, &["Name", "name"]), "Product");
    let slug = or_default(read_string(&data, &["slug", "Slug"]), &slugify(&name));
    let currency = or_default(
        read_string(&data, &["currency", "Currency"]),
        default_currency,
    );
    let cents = price_cents(&data);
    CatalogProductItemDto {
        id: row.id.to_string(),
        sku: or_default(read_string(&data, &["sku", "Sku"]), &slug),
        short_description: or_default(
            read_string(&data, &["shortDescription", "ShortDescription"]),
            &name,
        ),
        price_display: price_display(cents, &currency),
        image_keys: image_keys(&data),
        category: category_ref(row),
        media,
        stock: row.stock.map(|s| s.max(0)),
        price_cents: cents,
        currency,
        name,
        slug,
    }
}

fn detail(
    row: &CatalogProductRow,
    media: Vec<CatalogMediaDto>,
    default_currency: &str,
) -> CatalogProductDetailDto {
    let data = row.data();
    let it = item(row, media, default_currency);
    CatalogProductDetailDto {
        long_description: or_default(
            read_string(&data, &["longDescription", "LongDescription"]),
            &it.short_description,
        ),
        status: "active".into(),
        stock: stock_of(&data, row.stock),
        id: it.id,
        sku: it.sku,
        name: it.name,
        slug: it.slug,
        category: it.category,
        short_description: it.short_description,
        price_cents: it.price_cents,
        price_display: it.price_display,
        currency: it.currency,
        image_keys: it.image_keys,
        media: it.media,
    }
}

/// TS `listCategoriesFromCo` field rules: `displayOrder` is a number or numeric string, truncated.
fn display_order(data: &Map<String, Value>) -> i32 {
    let raw = match read_field(data, &["displayOrder", "DisplayOrder"]) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    raw.filter(|f| f.is_finite()).map_or(0, |f| {
        f.trunc().clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
    })
}

fn category(row: &CatalogCategoryRow) -> CatalogCategoryDto {
    let data = row.data();
    let name = or_default(read_string(&data, &["Name", "name"]), "Category");
    let description = match read_field(&data, &["description", "Description"]) {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        _ => None,
    };
    CatalogCategoryDto {
        id: row.id.to_string(),
        slug: or_default(read_string(&data, &["slug", "Slug"]), &slugify(&name)),
        display_order: display_order(&data),
        product_count: row.product_count,
        description,
        name,
    }
}

/// The live images of the products of one page, by product id (T45, ADR-0001 D62): `{id,
/// mimeType, byteLength, width, height, createdAt}` as TS plus a presigned GET `url` (the public
/// route cannot serve bytes to an anonymous caller any other way) and the alt text, first image
/// first. No images, an unconfigured storage or an image whose URL cannot be signed leave the list
/// empty: the catalog keeps serving, as TS did when the media projection failed (a database failure
/// of the projection included: it runs in a savepoint and is logged).
async fn product_images(
    state: &AppState,
    tenant: &TenantContext,
    tx: &mut TenantTx,
    rows: &[CatalogProductRow],
) -> Result<HashMap<Uuid, Vec<CatalogMediaDto>>, ApiError> {
    let mut out: HashMap<Uuid, Vec<CatalogMediaDto>> = HashMap::new();
    if !state.storage.is_configured() {
        return Ok(out);
    }
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    // A failing projection must not take the page down: it runs in a savepoint (an aborted
    // statement would poison the transaction the products were read in) and degrades to `[]`.
    let media = match tx
        .product_media_for_isolated(&ids)
        .await
        .map_err(|e| internal(&e))?
    {
        Ok(media) => media,
        Err(failure) => {
            tracing::warn!(error = %failure, "catalog images skipped: the media projection failed");
            return Ok(out);
        }
    };
    let Ok(scope) = Scope::new(tenant.id(), modules::MEDIA) else {
        return Ok(out);
    };
    let ttl = Duration::from_secs(CATALOG_MEDIA_URL_TTL_SECS);
    for m in media {
        let url = ObjectKey::parse(&m.object_key)
            .and_then(|key| state.storage.presign_get(&scope, &key, ttl));
        let Ok(url) = url else {
            tracing::warn!(media_id = %m.id, "catalog image skipped: its URL could not be signed");
            continue;
        };
        out.entry(m.product_id).or_default().push(CatalogMediaDto {
            id: m.id.to_string(),
            mime_type: m.content_type,
            byte_length: i32::try_from(m.size_bytes).unwrap_or(i32::MAX),
            width: m.width,
            height: m.height,
            created_at: m.created_at.to_rfc3339_opts(SecondsFormat::Millis, true),
            url,
            alt_text: m.alt_text,
        });
    }
    Ok(out)
}

// ── Query string (TS `ProductListQuerySchema`) ─────────────────────────────────────────────────

const MAX_PAGE_SIZE: i64 = 48;
const DEFAULT_PAGE_SIZE: i64 = 12;
/// Not in TS: bounds the offset and the `ILIKE` the public route runs.
const MAX_PAGE: i64 = 100_000;
const MAX_TEXT_CHARS: usize = 200;

#[derive(Debug, PartialEq, Eq)]
struct ListArgs {
    category: Option<String>,
    search: Option<String>,
    page: i64,
    page_size: i64,
}

/// zod `z.coerce.number().int().positive()` on a query value: digits only, at least 1.
fn positive_int(
    raw: Option<&String>,
    default: i64,
    max: i64,
    pointer: &str,
    errs: &mut Vec<FieldError>,
) -> i64 {
    let Some(raw) = raw else { return default };
    match raw.trim().parse::<i64>() {
        Ok(n) if (1..=max).contains(&n) && raw.trim().bytes().all(|b| b.is_ascii_digit()) => n,
        _ => {
            errs.push(FieldError {
                pointer: pointer.into(),
                detail: format!("must be an integer between 1 and {max}"),
            });
            default
        }
    }
}

fn text_param(
    query: &HashMap<String, String>,
    name: &str,
    errs: &mut Vec<FieldError>,
) -> Option<String> {
    let value = query.get(name)?;
    if value.contains('\0') || value.chars().count() > MAX_TEXT_CHARS {
        errs.push(FieldError {
            pointer: format!("/query/{name}"),
            detail: format!("must be at most {MAX_TEXT_CHARS} characters without NUL"),
        });
        return None;
    }
    // An empty value is "no filter", as in TS (`if (familySlug)` / `if (args.search)`).
    (!value.is_empty()).then(|| value.clone())
}

fn parse_list(query: &HashMap<String, String>) -> Result<ListArgs, ApiError> {
    let mut errs = Vec::new();
    let page = positive_int(query.get("page"), 1, MAX_PAGE, "/query/page", &mut errs);
    let page_size = positive_int(
        query.get("pageSize"),
        DEFAULT_PAGE_SIZE,
        MAX_PAGE_SIZE,
        "/query/pageSize",
        &mut errs,
    );
    let category = text_param(query, "category", &mut errs);
    let search = text_param(query, "search", &mut errs);
    if errs.is_empty() {
        Ok(ListArgs {
            category,
            search,
            page,
            page_size,
        })
    } else {
        Err(ApiError::validation(errs))
    }
}

// ── Handlers ───────────────────────────────────────────────────────────────────────────────────

/// 200 `{items, total, page, pageSize}` (400 `VALIDATION_ERROR` for a bad query). Unknown query
/// parameters are ignored, as zod strips them.
async fn list_products(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let args = parse_list(&query)?;
    let mut tx = begin(&state, &tenant).await?;
    let (total, rows) = tx
        .catalog_products(&CatalogQuery {
            category_slug: args.category.as_deref(),
            search: args.search.as_deref(),
            slug: None,
            limit: args.page_size,
            offset: (args.page - 1) * args.page_size,
        })
        .await
        .map_err(|e| internal(&e))?;
    let default_currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    let mut images = product_images(&state, &tenant, &mut tx, &rows).await?;
    let body = CatalogProductPageDto {
        items: rows
            .iter()
            .map(|r| {
                let media = images.remove(&r.id).unwrap_or_default();
                item(r, media, &default_currency)
            })
            .collect(),
        total,
        page: args.page,
        page_size: args.page_size,
    };
    Ok(Json(body).into_response())
}

/// 200 with the detail; 404 `NOT_FOUND` for an unknown, inactive, hidden or category-less product.
async fn product_by_slug(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    Path(slug): Path<String>,
) -> Result<Response, ApiError> {
    if slug.contains('\0') {
        return Err(ApiError::not_found());
    }
    let mut tx = begin(&state, &tenant).await?;
    let (_, rows) = tx
        .catalog_products(&CatalogQuery {
            slug: Some(&slug),
            limit: 1,
            ..CatalogQuery::default()
        })
        .await
        .map_err(|e| internal(&e))?;
    let row = rows.first().ok_or_else(ApiError::not_found)?;
    let mut images = product_images(&state, &tenant, &mut tx, &rows).await?;
    let media = images.remove(&row.id).unwrap_or_default();
    let default_currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    Ok(Json(detail(row, media, &default_currency)).into_response())
}

/// 200 with a BARE array (the TS body; braviktools-front reads `.items`, which stays undefined
/// there, see D49), ordered by `displayOrder` then name.
async fn list_categories(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
) -> Result<Response, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let rows = tx.catalog_categories().await.map_err(|e| internal(&e))?;
    let mut items: Vec<CatalogCategoryDto> = rows.iter().map(category).collect();
    items.sort_by_key(|c| c.display_order); // stable: name order inside an order value
    Ok(Json(items).into_response())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn data(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn price_display_matches_the_ts_es_ar_format() {
        assert_eq!(price_display(45000, "ARS"), "$450 ARS");
        assert_eq!(price_display(45050, "ARS"), "$450,50 ARS");
        assert_eq!(price_display(129_900, "ARS"), "$1.299 ARS");
        assert_eq!(price_display(3_200_000, "USD"), "US$32.000 USD");
        assert_eq!(price_display(1_234_567_805, "EUR"), "12.345.678,05 EUR");
        assert_eq!(price_display(0, "ARS"), "$0 ARS");
        assert_eq!(price_display(5, ""), "0,05");
    }

    #[test]
    fn price_cents_is_exact_for_integers_and_truncates_fractions() {
        assert_eq!(
            price_cents(&data(json!({"priceCents": 9_007_199_254_740_993_i64}))),
            9_007_199_254_740_993
        );
        assert_eq!(price_cents(&data(json!({"priceCents": 450.9}))), 450);
        assert_eq!(price_cents(&data(json!({"priceCents": "1999"}))), 1999);
        assert_eq!(price_cents(&data(json!({"priceCents": -5}))), 0);
        assert_eq!(price_cents(&data(json!({"priceCents": "abc"}))), 0);
        assert_eq!(price_cents(&data(json!({"price": 70}))), 70);
        assert_eq!(price_cents(&data(json!({}))), 0);
    }

    #[test]
    fn image_keys_accepts_arrays_json_strings_and_lists() {
        assert_eq!(
            image_keys(&data(json!({"imageKeys": [" a ", 3, ""]}))),
            ["a"]
        );
        assert_eq!(
            image_keys(&data(json!({"imageKeys": "[\"x\", \"y\"]"}))),
            ["x", "y"]
        );
        assert_eq!(
            image_keys(&data(json!({"imageKeys": "a, b\nc"}))),
            ["a", "b", "c"]
        );
        assert!(image_keys(&data(json!({"imageKeys": 4}))).is_empty());
    }

    #[test]
    fn slugify_folds_accents_and_falls_back() {
        assert_eq!(
            slugify("Taladro Percutor Ñandú 18V!"),
            "taladro-percutor-nandu-18v"
        );
        assert_eq!(slugify("***"), "product");
    }

    #[test]
    fn list_query_follows_the_zod_schema() {
        let q = |pairs: &[(&str, &str)]| -> HashMap<String, String> {
            pairs
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect()
        };
        let ok = parse_list(&q(&[
            ("category", "x"),
            ("search", ""),
            ("page", "2"),
            ("pageSize", "48"),
        ]))
        .unwrap();
        assert_eq!(
            ok,
            ListArgs {
                category: Some("x".into()),
                search: None,
                page: 2,
                page_size: 48
            }
        );
        assert_eq!(parse_list(&q(&[])).unwrap().page_size, 12);
        for bad in [
            ("page", "0"),
            ("page", "1.5"),
            ("page", "-1"),
            ("page", ""),
            ("pageSize", "49"),
            ("pageSize", "abc"),
            ("search", "a\0b"),
        ] {
            assert!(parse_list(&q(&[bad])).is_err(), "{bad:?}");
        }
    }
}
