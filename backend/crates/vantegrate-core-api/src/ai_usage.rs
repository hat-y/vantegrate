//! AI spend and monthly caps (`/api/v1/admin/ai-usage`, T26), and the stop of an application's own
//! cap. The general cap lives in the VantiOS settings and only limits VantiOS; the cap of an
//! application (`arconte`, `sellium`, or `vantios` for what runs outside both) limits its calls.

use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{get, put};
use chrono::Utc;
use serde::Deserialize;
use serde_json::Value;
use vantegrate_core_store::ai_usage::{AiAppCap, AiSpendRow};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::vantios::{AiSettings, buenos_aires_month_calendar};
use vantegrate_core_store::{StoreError, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::ai_usage::{
    AiCapAction, AiCapDto, AiUsageDayDto, AiUsageDto, AiUsageKind, AiUsageKindDto, AiUsageOfAppDto,
};
use vantegrate_core_types::grants::{Action, ResourceType, SETUP_KEY};
use vantegrate_core_types::modules;
use vantegrate_core_types::vantios::TOOL_USAGE;

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::vantios::{recheck_manage, seconds_until_next_month};

const GENERAL: &str = "general";
/// The scopes of an application, each with the licence it needs.
const APPS: [(&str, &str); 3] = [
    ("arconte", modules::ARCONTE),
    ("sellium", modules::SELLIUM_CHAT),
    ("vantios", modules::VANTIOS),
];

// ---- The stop --------------------------------------------------------------------------------

/// Whether the cap of `scope` stops its AI right now.
pub(crate) async fn stopped(tx: &mut TenantTx, scope: &str) -> Result<bool, StoreError> {
    tx.ai_app_stopped(scope).await
}

/// [`stopped`] as the 429 of a call a person made.
pub(crate) async fn ensure_open(tx: &mut TenantTx, scope: &str) -> Result<(), ApiError> {
    if !stopped(tx, scope).await.map_err(|e| internal(&e))? {
        return Ok(());
    }
    let name = match scope {
        "arconte" => "Arconte",
        "sellium" => "Sellium",
        _ => "VantiOS",
    };
    let mut e = ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "AI_APP_CAP_REACHED",
        format!(
            "Se llegó al tope mensual de IA de {name}. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el tope de la aplicación."
        ),
    );
    e.retry_after = Some(seconds_until_next_month(Utc::now()));
    Err(e)
}

// ---- Routes ----------------------------------------------------------------------------------

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(read))
        .route("/caps/{scope}", put(write_cap).delete(delete_cap))
}

/// One of the licences of [`APPS`], else `403 MODULE_NOT_LICENSED`.
async fn licensed(parts: &mut Parts, state: &AppState) -> Result<Principal, ApiError> {
    let principal = Principal::from_request_parts(parts, state).await?;
    if !APPS.iter().any(|(_, m)| has(&principal, m)) {
        return Err(ApiError::module_not_licensed(modules::VANTIOS));
    }
    Ok(principal)
}

fn has(principal: &Principal, module: &str) -> bool {
    principal.modules.iter().any(|m| m == module)
}

fn manages(principal: &Principal) -> Result<(), ApiError> {
    principal.require(ResourceType::Setup, SETUP_KEY, Action::Manage)
}

/// `setup:manage` or `tool.vantios-usage:execute`.
struct Viewer(Principal);

impl FromRequestParts<AppState> for Viewer {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = licensed(parts, state).await?;
        if manages(&principal).is_err() {
            principal.require(ResourceType::Tool, TOOL_USAGE, Action::Execute)?;
        }
        Ok(Self(principal))
    }
}

/// `setup:manage`.
struct Manager(Principal);

impl FromRequestParts<AppState> for Manager {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = licensed(parts, state).await?;
        manages(&principal)?;
        Ok(Self(principal))
    }
}

/// The application `scope` names, or 404: unknown, or without its licence.
fn app_of<'a>(principal: &Principal, scope: &'a str) -> Result<&'a str, ApiError> {
    if APPS
        .iter()
        .any(|(app, module)| *app == scope && has(principal, module))
    {
        Ok(scope)
    } else {
        Err(ApiError::not_found())
    }
}

fn general_dto(s: &AiSettings) -> Option<AiCapDto> {
    s.monthly_budget_cents.map(|cents| AiCapDto {
        cap_cents: i32::try_from(cents).unwrap_or(i32::MAX),
        warn_at_percent: u8::try_from(s.alert_threshold_pct).unwrap_or(100),
        on_limit: if s.cap_policy == "pause" {
            AiCapAction::Pause
        } else {
            AiCapAction::Degrade
        },
    })
}

fn app_dto(cap: &AiAppCap) -> AiCapDto {
    AiCapDto {
        cap_cents: cap.cap_cents,
        warn_at_percent: u8::try_from(cap.warn_at_percent).unwrap_or(100),
        on_limit: if cap.on_limit == "pause" {
            AiCapAction::Pause
        } else {
            AiCapAction::Warn
        },
    }
}

fn action_key(action: AiCapAction) -> &'static str {
    match action {
        AiCapAction::Warn => "warn",
        AiCapAction::Degrade => "degrade",
        AiCapAction::Pause => "pause",
    }
}

// ---- Reading ---------------------------------------------------------------------------------

/// What each ledger source was used for, in the order that breaks ties of cost.
const KINDS: [(AiUsageKind, &[&str]); 9] = [
    (
        AiUsageKind::Vantios,
        &["chat_web", "chat_desktop", "chat_mobile", "event_batch"],
    ),
    (AiUsageKind::Voice, &["voice"]),
    (AiUsageKind::Search, &["embedding"]),
    (AiUsageKind::Playground, &["playground"]),
    (AiUsageKind::DocumentReading, &["arconte_read", "ocr"]),
    (AiUsageKind::ModelComparison, &["arconte_test"]),
    (AiUsageKind::CustomerAssistant, &["chat_bot"]),
    (AiUsageKind::ChatSummary, &["chat_summary"]),
    (AiUsageKind::AssistantTest, &["assistant_test"]),
];

#[derive(Debug, Default, Clone, Copy)]
struct Total {
    uses: i64,
    unknown: i64,
    cost: i64,
}

impl Total {
    fn of<'a>(rows: impl Iterator<Item = &'a AiSpendRow>) -> Self {
        rows.fold(Self::default(), |t, r| Self {
            uses: t.uses + r.uses,
            unknown: t.unknown + r.unknown_cost_uses,
            cost: t.cost + r.cost_micro_usd,
        })
    }
}

fn count(n: i64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn by_kind(rows: &[&AiSpendRow]) -> Vec<AiUsageKindDto> {
    let mut kinds: Vec<AiUsageKindDto> = KINDS
        .iter()
        .filter_map(|(kind, sources)| {
            let t = Total::of(
                rows.iter()
                    .copied()
                    .filter(|r| sources.contains(&r.source.as_str())),
            );
            (t.uses > 0).then(|| AiUsageKindDto {
                kind: *kind,
                uses: count(t.uses),
                unknown_cost_uses: count(t.unknown),
                cost_micro_usd: t.cost,
            })
        })
        .collect();
    kinds.sort_by_key(|k| std::cmp::Reverse(k.cost_micro_usd));
    kinds
}

fn by_app(
    principal: &Principal,
    rows: &[AiSpendRow],
    caps: &[(String, AiAppCap)],
) -> Vec<AiUsageOfAppDto> {
    let spending: BTreeSet<&str> = rows.iter().map(|r| r.scope.as_str()).collect();
    let mut apps: Vec<AiUsageOfAppDto> = APPS
        .iter()
        .filter(|(app, module)| has(principal, module) || spending.contains(app))
        .map(|(app, _)| {
            let t = Total::of(rows.iter().filter(|r| r.scope == *app));
            AiUsageOfAppDto {
                app: (*app).to_string(),
                uses: count(t.uses),
                unknown_cost_uses: count(t.unknown),
                cost_micro_usd: t.cost,
                cap: caps.iter().find(|(a, _)| a == app).map(|(_, c)| app_dto(c)),
            }
        })
        .collect();
    apps.sort_by_key(|a| std::cmp::Reverse(a.cost_micro_usd));
    apps
}

#[derive(Debug, Deserialize)]
struct ReadQuery {
    app: Option<String>,
}

async fn read(
    State(state): State<AppState>,
    Viewer(principal): Viewer,
    Query(query): Query<ReadQuery>,
) -> Result<axum::Json<AiUsageDto>, ApiError> {
    let app = match query.app.as_deref() {
        None => None,
        Some(scope) => Some(app_of(&principal, scope)?),
    };
    let mut tx = begin(&state, &principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let caps = tx.ai_app_caps().await.map_err(|e| internal(&e))?;
    let rows = tx.ai_spend_month().await.map_err(|e| internal(&e))?;
    let asked: Vec<&AiSpendRow> = rows
        .iter()
        .filter(|r| app.is_none_or(|a| r.scope == a))
        .collect();
    let total = Total::of(asked.iter().copied());
    let mut days: BTreeMap<&str, i64> = BTreeMap::new();
    for r in &asked {
        *days.entry(r.day.as_str()).or_default() += r.cost_micro_usd;
    }
    let general_cap = general_dto(&settings);
    let cap = match app {
        None => general_cap.clone(),
        Some(a) => caps.iter().find(|(k, _)| k == a).map(|(_, c)| app_dto(c)),
    };
    let (month_start, today, days_in_month) = buenos_aires_month_calendar(Utc::now());
    Ok(axum::Json(AiUsageDto {
        app: app.map(str::to_string),
        month_start,
        today,
        days_in_month,
        cost_micro_usd: total.cost,
        uses: count(total.uses),
        unknown_cost_uses: count(total.unknown),
        by_day: days
            .into_iter()
            .map(|(day, cost_micro_usd)| AiUsageDayDto {
                day: day.to_string(),
                cost_micro_usd,
            })
            .collect(),
        by_kind: by_kind(&asked),
        by_app: match app {
            None => by_app(&principal, &rows, &caps),
            Some(_) => Vec::new(),
        },
        cap,
        general_cap,
        company_cost_micro_usd: Total::of(rows.iter()).cost,
        can_change: manages(&principal).is_ok(),
    }))
}

// ---- Changing caps ---------------------------------------------------------------------------

/// What `scope` accepts: `degrade` only for the general cap, `warn` only for an application.
fn validate(scope: &str, cap: &AiCapDto) -> Result<(), ApiError> {
    let mut errors = Vec::new();
    let mut refuse = |pointer: &str, detail: &str| {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        });
    };
    if cap.cap_cents < 0 {
        refuse("/capCents", "El tope mensual no puede ser negativo.");
    }
    if !(1..=100).contains(&cap.warn_at_percent) {
        refuse(
            "/warnAtPercent",
            "El aviso debe estar entre 1 % y 100 % del tope.",
        );
    }
    match (scope == GENERAL, cap.on_limit) {
        (true, AiCapAction::Warn) => refuse(
            "/onLimit",
            "El tope general solo puede seguir con el modelo económico o pausar.",
        ),
        (false, AiCapAction::Degrade) => refuse(
            "/onLimit",
            "El tope de una aplicación solo puede avisar o pausar.",
        ),
        _ => {}
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors))
    }
}

async fn audit(
    tx: &mut TenantTx,
    principal: &Principal,
    scope: &str,
    before: Option<&AiCapDto>,
    after: Option<&AiCapDto>,
) -> Result<(), ApiError> {
    let json = |c: &AiCapDto| serde_json::to_value(c).unwrap_or(Value::Null);
    let (before, after) = (before.map(json), after.map(json));
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: principal.user.id,
        action: if after.is_some() { "update" } else { "delete" },
        section: "vantios",
        target_type: "settings",
        target_key: &format!("ai-cap-{scope}"),
        before: before.as_ref(),
        after: after.as_ref(),
    })
    .await
    .map_err(|e| internal(&e))
}

/// Sets (`Some`) or removes (`None`) the cap of `scope`, audited once and not at all when nothing
/// changes. `setup:manage` is read again inside the transaction that writes.
async fn change(
    state: &AppState,
    principal: &Principal,
    scope: &str,
    next: Option<&AiCapDto>,
) -> Result<(), ApiError> {
    let actor = principal.user.id;
    let mut tx = begin(state, &principal.tenant).await?;
    recheck_manage(&mut tx, actor).await?;
    if scope == GENERAL {
        let current = tx.ai_settings().await.map_err(|e| internal(&e))?;
        let mut settings = current.clone();
        match next {
            None => settings.monthly_budget_cents = None,
            Some(cap) => {
                settings.monthly_budget_cents = Some(i64::from(cap.cap_cents));
                settings.alert_threshold_pct = i32::from(cap.warn_at_percent);
                settings.cap_policy = action_key(cap.on_limit).into();
            }
        }
        if settings != current {
            tx.upsert_ai_settings(&settings, Some(actor))
                .await
                .map_err(|e| internal(&e))?;
            let before = general_dto(&current);
            audit(&mut tx, principal, scope, before.as_ref(), next).await?;
        }
    } else {
        let current = tx.ai_app_cap(scope).await.map_err(|e| internal(&e))?;
        let before = current.as_ref().map(app_dto);
        if before.as_ref() != next {
            match next {
                None => {
                    tx.delete_ai_app_cap(scope)
                        .await
                        .map_err(|e| internal(&e))?;
                }
                Some(cap) => {
                    let row = AiAppCap {
                        cap_cents: cap.cap_cents,
                        warn_at_percent: i16::from(cap.warn_at_percent),
                        on_limit: action_key(cap.on_limit).into(),
                    };
                    tx.put_ai_app_cap(scope, &row, actor)
                        .await
                        .map_err(|e| internal(&e))?;
                }
            }
            audit(&mut tx, principal, scope, before.as_ref(), next).await?;
        }
    }
    tx.commit().await.map_err(|e| internal(&e))
}

fn scope_of<'a>(principal: &Principal, scope: &'a str) -> Result<&'a str, ApiError> {
    if scope == GENERAL {
        Ok(scope)
    } else {
        app_of(principal, scope)
    }
}

async fn write_cap(
    State(state): State<AppState>,
    Manager(principal): Manager,
    Path(scope): Path<String>,
    body: Bytes,
) -> Result<axum::Json<AiCapDto>, ApiError> {
    let scope = scope_of(&principal, &scope)?;
    let cap: AiCapDto = parse_json(&body)?;
    validate(scope, &cap)?;
    change(&state, &principal, scope, Some(&cap)).await?;
    Ok(axum::Json(cap))
}

async fn delete_cap(
    State(state): State<AppState>,
    Manager(principal): Manager,
    Path(scope): Path<String>,
) -> Result<StatusCode, ApiError> {
    let scope = scope_of(&principal, &scope)?;
    change(&state, &principal, scope, None).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_source_of_the_ledger_has_exactly_one_kind() {
        let migration = include_str!("../../../migrations/0096_ai_usage_app.sql");
        let (_, list) = migration.split_once("source IN (").unwrap();
        let (list, _) = list.split_once(')').unwrap();
        for source in list.split(',').map(|s| s.trim().trim_matches('\'')) {
            let kinds = KINDS.iter().filter(|(_, s)| s.contains(&source)).count();
            assert_eq!(kinds, 1, "{source}");
        }
    }
}
