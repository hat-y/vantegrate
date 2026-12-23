//! `/api/v1/admin/settings` (T59, S34, ADR-0001 D51): tenant settings. Every route needs
//! `setup:manage` (401 without a session, 403 without the capability); `PUT /bot-environment` also
//! needs `tool.bot-environment:execute`, asked again inside its transaction.
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /currency` | 200 `{currency}` (`ARS` until the tenant chooses) | |
//! | `PUT /currency` | 200 `{currency}` | 400 `VALIDATION_ERROR` (unknown currency, unknown member) |
//! | `GET /bot-environment` | 200 `{environment}` (`prod` until the tenant chooses; T70, D57) | |
//! | `PUT /bot-environment` | 200 `{environment}` | 400 `VALIDATION_ERROR` (not `[a-z0-9_-]{1,32}`, unknown member) |
//!
//! Only `ARS` and `USD` are accepted, exactly as written. A change appends one
//! `setup_audit_trail` row (before/after) in its transaction; a PUT of the current value writes
//! nothing. The default is applied by the records API when a Product is created without
//! `currency` (see `records::apply_tenant_currency`); existing records are never rewritten.

use axum::Json;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Extension, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::Value;
use sha2::{Digest, Sha256};
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::settings::{CompanyProfilePatch, CompanyProfileRow, NewTenantBrandLogo};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::settings::{
    BotEnvironmentSettingDto, COMPANY_LOGO_BODY_LIMIT, COMPANY_LOGO_CONTENT_TYPES,
    COMPANY_LOGO_MAX_BYTES, COMPANY_LOGO_MAX_DIMENSION, CompanyProfileDto, CurrencySettingDto,
    PublicBrandDto, SUPPORTED_CURRENCIES, UpdateBotEnvironmentRequest, UpdateCompanyProfileRequest,
    UpdateCurrencyRequest, is_supported_currency, is_valid_bot_environment, is_valid_timezone,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{BotEnvironmentWrite, RequireCapability, SetupManage, recheck};
use crate::error::ApiError;
use crate::media_image::{Sniffed, sniff};
use crate::multipart;
use crate::permission_sets::{begin, internal};

const PUBLIC_BRAND_CACHE_CONTROL: &str = "public, max-age=60";
const PUBLIC_LOGO_CACHE_CONTROL: &str = "public, max-age=300, stale-while-revalidate=3600";

const COMPANY_PROFILE_KEYS: [&str; 6] = [
    "displayName",
    "legalName",
    "taxId",
    "supportEmail",
    "website",
    "timezone",
];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/currency", get(read_currency).put(write_currency))
        .route(
            "/bot-environment",
            get(read_bot_environment).put(write_bot_environment),
        )
        .route("/company", get(read_company).put(write_company))
        .route(
            "/company/logo",
            post(upload_company_logo).delete(delete_company_logo),
        )
}

/// Public branding routes mounted under `/api/v1/auth` (tenant resolved via `Host`, no session).
pub fn public_brand_routes() -> Router<AppState> {
    Router::new()
        .route("/brand", get(read_public_brand))
        .route("/brand/logo", get(serve_public_brand_logo))
}

fn field_error(pointer: &str, detail: String) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail,
    }])
}

/// A JSON object whose only allowed member is `member`.
fn strict_object(body: &Bytes, member: &str) -> Result<Value, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(field_error("", "request body must be a JSON object".into()));
    };
    if let Some(unknown) = map.keys().find(|k| k.as_str() != member) {
        let pointer = format!("/{}", unknown.replace('~', "~0").replace('/', "~1"));
        return Err(field_error(&pointer, format!("unknown member {unknown}")));
    }
    Ok(Value::Object(map))
}

/// `{ "environment": "<[a-z0-9_-]{1,32}>" }` and nothing else.
fn parse_environment_body(body: &Bytes) -> Result<String, ApiError> {
    let req: UpdateBotEnvironmentRequest =
        serde_json::from_value(strict_object(body, "environment")?).map_err(|_| {
            field_error(
                "/environment",
                "environment is required and must be text".into(),
            )
        })?;
    if !is_valid_bot_environment(&req.environment) {
        return Err(field_error(
            "/environment",
            "environment must be 1 to 32 lower-case letters, digits, '-' or '_'".into(),
        ));
    }
    Ok(req.environment)
}

/// `{ "currency": "ARS" | "USD" }` and nothing else.
fn parse_body(body: &Bytes) -> Result<String, ApiError> {
    let req: UpdateCurrencyRequest = serde_json::from_value(strict_object(body, "currency")?)
        .map_err(|_| field_error("/currency", "currency is required and must be text".into()))?;
    if !is_supported_currency(&req.currency) {
        return Err(field_error(
            "/currency",
            format!(
                "currency must be one of {}",
                SUPPORTED_CURRENCIES.join(", ")
            ),
        ));
    }
    Ok(req.currency)
}

async fn read_currency(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<CurrencySettingDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    Ok(Json(CurrencySettingDto { currency }))
}

async fn write_currency(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Json<CurrencySettingDto>, ApiError> {
    let currency = parse_body(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.set_default_currency(&currency, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(CurrencySettingDto { currency }))
}

async fn read_bot_environment(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<BotEnvironmentSettingDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let environment = tx.bot_environment().await.map_err(|e| internal(&e))?;
    Ok(Json(BotEnvironmentSettingDto { environment }))
}

async fn write_bot_environment(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<BotEnvironmentWrite>,
    body: Bytes,
) -> Result<Json<BotEnvironmentSettingDto>, ApiError> {
    let environment = parse_environment_body(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<BotEnvironmentWrite>(&mut tx, guard.principal.user.id).await?;
    tx.set_bot_environment(&environment, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(BotEnvironmentSettingDto { environment }))
}

fn company_dto(row: CompanyProfileRow) -> CompanyProfileDto {
    CompanyProfileDto {
        display_name: row.display_name,
        slug: row.slug,
        legal_name: row.legal_name,
        tax_id: row.tax_id,
        support_email: row.support_email,
        website: row.website,
        timezone: row.timezone,
        has_logo: row.has_logo,
        logo_version: row.logo_version,
        logo_width: row.logo_width,
        logo_height: row.logo_height,
        logo_content_type: row.logo_content_type,
    }
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn clean_optional(
    value: Option<String>,
    max_chars: usize,
    pointer: &str,
    label: &str,
    errors: &mut Vec<FieldError>,
) -> Option<String> {
    let trimmed = value.as_deref().map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return None;
    }
    if has_control_chars(trimmed) {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: format!("{label} contiene caracteres no permitidos"),
        });
        return None;
    }
    if trimmed.chars().count() > max_chars {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: format!("{label} no puede superar los {max_chars} caracteres"),
        });
        return None;
    }
    Some(trimmed.to_string())
}

fn is_valid_support_email(value: &str) -> bool {
    if !(3..=254).contains(&value.len()) || value.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

fn is_valid_website(value: &str) -> bool {
    if !(4..=255).contains(&value.len()) || value.chars().any(char::is_whitespace) {
        return false;
    }
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"));
    let Some(rest) = rest else {
        return false;
    };
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    !host.is_empty()
        && (host == "localhost"
            || (host.contains('.') && !host.starts_with('.') && !host.ends_with('.')))
}

fn parse_company_body(body: &Bytes) -> Result<CompanyProfilePatch, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(field_error("", "request body must be a JSON object".into()));
    };
    if let Some(unknown) = map
        .keys()
        .find(|k| !COMPANY_PROFILE_KEYS.contains(&k.as_str()))
    {
        let pointer = format!("/{}", unknown.replace('~', "~0").replace('/', "~1"));
        return Err(field_error(&pointer, format!("unknown member {unknown}")));
    }
    let req: UpdateCompanyProfileRequest =
        serde_json::from_value(Value::Object(map)).map_err(|_| {
            field_error(
                "",
                "los datos de la empresa tienen un formato inválido".into(),
            )
        })?;

    let mut errors = Vec::new();
    let display_name = req.display_name.trim().to_string();
    if display_name.is_empty() || display_name.chars().count() > 80 {
        errors.push(FieldError {
            pointer: "/displayName".into(),
            detail: "El nombre visible es obligatorio y puede tener hasta 80 caracteres".into(),
        });
    } else if has_control_chars(&display_name) {
        errors.push(FieldError {
            pointer: "/displayName".into(),
            detail: "El nombre visible contiene caracteres no permitidos".into(),
        });
    }

    let legal_name = clean_optional(
        req.legal_name,
        120,
        "/legalName",
        "La razón social",
        &mut errors,
    );
    let tax_id = clean_optional(
        req.tax_id,
        40,
        "/taxId",
        "La identificación fiscal",
        &mut errors,
    );
    let support_email = clean_optional(
        req.support_email,
        254,
        "/supportEmail",
        "El correo de soporte",
        &mut errors,
    );
    if let Some(ref email) = support_email
        && !is_valid_support_email(email)
    {
        errors.push(FieldError {
            pointer: "/supportEmail".into(),
            detail: "Ingresá un correo de soporte válido".into(),
        });
    }

    let website = clean_optional(req.website, 255, "/website", "El sitio web", &mut errors);
    if let Some(ref url) = website
        && !is_valid_website(url)
    {
        errors.push(FieldError {
            pointer: "/website".into(),
            detail: "El sitio web debe comenzar con https:// o http://".into(),
        });
    }

    let timezone = req.timezone.trim().to_string();
    if !is_valid_timezone(&timezone) {
        errors.push(FieldError {
            pointer: "/timezone".into(),
            detail: "Seleccioná una zona horaria IANA válida".into(),
        });
    }

    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }

    Ok(CompanyProfilePatch {
        display_name,
        legal_name,
        tax_id,
        support_email,
        website,
        timezone,
    })
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn parse_logo_upload(headers: &HeaderMap, body: &[u8]) -> Result<NewTenantBrandLogo, ApiError> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| {
            field_error(
                "/file",
                "Se requiere Content-Type multipart/form-data".into(),
            )
        })?;
    let boundary = multipart::boundary(content_type).ok_or_else(|| {
        field_error(
            "/file",
            "El cuerpo debe enviarse como multipart/form-data".into(),
        )
    })?;
    let parts = multipart::parse(body, &boundary)
        .map_err(|msg| field_error("/file", format!("No se pudo leer el archivo: {msg}")))?;
    let file = parts
        .into_iter()
        .find(|p| p.name == "file")
        .ok_or_else(|| field_error("/file", "Seleccioná una imagen para subir".into()))?;
    if file.data.is_empty() {
        return Err(field_error("/file", "El archivo está vacío".into()));
    }
    if file.data.len() > COMPANY_LOGO_MAX_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            crate::error::code::PAYLOAD_TOO_LARGE,
            "El logo no puede superar los 2 MB",
        ));
    }
    let info = match sniff(file.data) {
        Sniffed::Image(info) if COMPANY_LOGO_CONTENT_TYPES.contains(&info.content_type) => info,
        Sniffed::Image(_) | Sniffed::NotAnImage => {
            return Err(ApiError::new(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "COMPANY_LOGO_TYPE_NOT_ALLOWED",
                "El logo debe estar en formato PNG, JPG o WebP",
            ));
        }
        Sniffed::Unreadable(_) => {
            return Err(ApiError::unprocessable(
                "MEDIA_DIMENSIONS_UNREADABLE",
                "No pudimos leer las dimensiones de la imagen",
                vec![FieldError {
                    pointer: "/file".into(),
                    detail: "El archivo de imagen está dañado o incompleto".into(),
                }],
            ));
        }
    };
    if info.width > COMPANY_LOGO_MAX_DIMENSION || info.height > COMPANY_LOGO_MAX_DIMENSION {
        return Err(field_error(
            "/file",
            format!(
                "El logo no puede superar {COMPANY_LOGO_MAX_DIMENSION}×{COMPANY_LOGO_MAX_DIMENSION} px"
            ),
        ));
    }
    Ok(NewTenantBrandLogo {
        content_type: info.content_type.to_string(),
        bytes: file.data.to_vec(),
        sha256: sha256_hex(file.data),
        width: info.width as i32,
        height: info.height as i32,
    })
}

async fn read_company(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<CompanyProfileDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let profile = tx.company_profile().await.map_err(|e| internal(&e))?;
    Ok(Json(company_dto(profile)))
}

async fn write_company(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Json<CompanyProfileDto>, ApiError> {
    let patch = parse_company_body(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let (profile, _) = tx
        .update_company_profile(&patch, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(company_dto(profile)))
}

async fn upload_company_logo(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    request: Request,
) -> Result<Json<CompanyProfileDto>, ApiError> {
    let (parts, body) = request.into_parts();
    let bytes = axum::body::to_bytes(body, COMPANY_LOGO_BODY_LIMIT)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                crate::error::code::PAYLOAD_TOO_LARGE,
                "El logo no puede superar los 2 MB",
            )
        })?;
    let logo = parse_logo_upload(&parts.headers, &bytes)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let profile = tx
        .set_tenant_brand_logo(&logo, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(company_dto(profile)))
}

async fn delete_company_logo(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<CompanyProfileDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let (profile, _) = tx
        .delete_tenant_brand_logo(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(company_dto(profile)))
}

async fn read_public_brand(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
) -> Result<Response, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let profile = tx.company_profile().await.map_err(|e| internal(&e))?;
    let dto = PublicBrandDto {
        name: profile.display_name,
        slug: profile.slug,
        has_logo: profile.has_logo,
        logo_version: profile.logo_version,
        logo_width: profile.logo_width,
        logo_height: profile.logo_height,
    };
    let mut res = Json(dto).into_response();
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(PUBLIC_BRAND_CACHE_CONTROL),
    );
    Ok(res)
}

pub(crate) fn etag_matches(if_none_match: &str, etag: &str) -> bool {
    if_none_match.split(',').any(|raw| {
        let candidate = raw.trim();
        candidate == "*"
            || candidate == etag
            || candidate.strip_prefix("W/").is_some_and(|w| w == etag)
    })
}

async fn serve_public_brand_logo(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let Some(logo) = tx.tenant_brand_logo().await.map_err(|e| internal(&e))? else {
        return Err(ApiError::not_found());
    };
    let etag = format!("\"{}\"", logo.sha256);
    let etag_header = HeaderValue::from_str(&etag).map_err(|e| ApiError::internal(&e))?;
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| etag_matches(v, &etag))
    {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag_header)
            .header(header::CACHE_CONTROL, PUBLIC_LOGO_CACHE_CONTROL)
            .body(Body::empty())
            .map_err(|e| ApiError::internal(&e));
    }
    let content_type =
        HeaderValue::from_str(&logo.content_type).map_err(|e| ApiError::internal(&e))?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ETAG, etag_header)
        .header(header::CACHE_CONTROL, PUBLIC_LOGO_CACHE_CONTROL)
        .body(Body::from(logo.bytes))
        .map_err(|e| ApiError::internal(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(s: &str) -> Bytes {
        Bytes::from(s.to_string())
    }

    #[test]
    fn environment_body_accepts_only_valid_slugs() {
        assert_eq!(
            parse_environment_body(&body(r#"{"environment":"dev"}"#)).unwrap(),
            "dev"
        );
        for bad in [
            r#"{"environment":"Dev"}"#,
            r#"{"environment":""}"#,
            r#"{"environment":null}"#,
            r#"{"environment":5}"#,
            r#"{}"#,
            r#"{"environment":"dev","x":1}"#,
            r#"{"currency":"USD"}"#,
            r#"[]"#,
        ] {
            let err = parse_environment_body(&body(bad)).unwrap_err();
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[test]
    fn accepts_only_exact_supported_currencies() {
        assert_eq!(parse_body(&body(r#"{"currency":"USD"}"#)).unwrap(), "USD");
        assert_eq!(parse_body(&body(r#"{"currency":"ARS"}"#)).unwrap(), "ARS");
        for bad in [
            r#"{"currency":"EUR"}"#,
            r#"{"currency":"usd"}"#,
            r#"{"currency":""}"#,
            r#"{"currency":null}"#,
            r#"{"currency":5}"#,
            r#"{}"#,
            r#"{"currency":"USD","x":1}"#,
            r#"[]"#,
            r#"nope"#,
        ] {
            let err = parse_body(&body(bad)).unwrap_err();
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[test]
    fn company_body_validates_fields_and_normalizes_optionals() {
        let patch = parse_company_body(&body(
            r#"{
                "displayName": "  Bravik  ",
                "legalName": "  Bravik S.A.  ",
                "taxId": "  ",
                "supportEmail": "soporte@bravik.com.ar",
                "website": "https://bravik.com.ar",
                "timezone": "America/Argentina/Buenos_Aires"
            }"#,
        ))
        .unwrap();
        assert_eq!(patch.display_name, "Bravik");
        assert_eq!(patch.legal_name.as_deref(), Some("Bravik S.A."));
        assert_eq!(patch.tax_id, None);
        assert_eq!(
            patch.support_email.as_deref(),
            Some("soporte@bravik.com.ar")
        );
        assert_eq!(patch.website.as_deref(), Some("https://bravik.com.ar"));
        assert_eq!(patch.timezone, "America/Argentina/Buenos_Aires");

        for bad in [
            r#"{"displayName":"","timezone":"UTC"}"#,
            r#"{"displayName":"Bravik","timezone":"UTC","extra":1}"#,
            r#"{"displayName":"Bravik","supportEmail":"no-at","timezone":"UTC"}"#,
            r#"{"displayName":"Bravik","website":"javascript:alert(1)","timezone":"UTC"}"#,
            r#"{"displayName":"Bravik","timezone":"America/.."}"#,
            r#"{"displayName":"Bra\nvik","timezone":"UTC"}"#,
        ] {
            let err = parse_company_body(&body(bad)).unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    fn multipart_file(filename: &str, data: &[u8]) -> (HeaderMap, Vec<u8>) {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("multipart/form-data; boundary=BOUND"),
        );
        let mut out = Vec::new();
        out.extend_from_slice(
            format!(
                "--BOUND\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n\r\n"
            )
            .as_bytes(),
        );
        out.extend_from_slice(data);
        out.extend_from_slice(b"\r\n--BOUND--\r\n");
        (headers, out)
    }

    fn png_header(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]);
        b
    }

    #[test]
    fn logo_upload_sniffs_allowed_raster_types_and_rejects_svg_or_gif() {
        let (headers, ok_body) = multipart_file("logo.png", &png_header(320, 96));
        let logo = parse_logo_upload(&headers, &ok_body).unwrap();
        assert_eq!(logo.content_type, "image/png");
        assert_eq!((logo.width, logo.height), (320, 96));
        assert_eq!(logo.sha256.len(), 64);

        let (headers, svg_body) =
            multipart_file("evil.svg", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
        assert_eq!(
            parse_logo_upload(&headers, &svg_body).unwrap_err().status,
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );

        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&[0x20, 0x00, 0x10, 0x00]);
        let (headers, gif_body) = multipart_file("anim.gif", &gif);
        assert_eq!(
            parse_logo_upload(&headers, &gif_body).unwrap_err().status,
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );

        let (headers, huge_body) = multipart_file("huge.png", &png_header(5000, 100));
        assert_eq!(
            parse_logo_upload(&headers, &huge_body).unwrap_err().status,
            StatusCode::BAD_REQUEST
        );
    }

    #[test]
    fn etag_matching_handles_strong_weak_and_wildcard() {
        let etag = "\"abc123\"";
        assert!(etag_matches("\"abc123\"", etag));
        assert!(etag_matches("W/\"abc123\"", etag));
        assert!(etag_matches("\"other\", \"abc123\"", etag));
        assert!(etag_matches("*", etag));
        assert!(!etag_matches("\"other\"", etag));
    }
}
