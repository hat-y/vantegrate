//! Capability checks (T9a, ADR-0002, S23). [`Principal`] is the authenticated user together with
//! their role key and effective capabilities; it is loaded ONCE per request (the first extractor
//! that needs it queries, the result is kept in the request extensions) and everything else
//! asks it. [`RequireCapability`] turns one capability into a route guard: `setup:manage` is the
//! admin capability, there is no admin role (D16).
//!
//! Order of failures, like the TS `authenticate` + `requirePermission` pair: no/invalid token or
//! unknown/inactive user = 401, authenticated without the capability = 403.

use std::marker::PhantomData;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::grants::{
    Action, ActionMask, CapabilitySet, Grant, ResourceType, SETUP_KEY, TOOL_ASSISTANT_RUNTIME,
    TOOL_BOT_ENVIRONMENT, TOOL_CHAT_FOLDERS,
};

use crate::app::AppState;
use crate::auth::AuthUser;
use crate::error::ApiError;

/// The authenticated, active user of the Host's tenant with everything authorization needs.
#[derive(Debug, Clone)]
pub struct Principal {
    pub user: vantegrate_core_store::auth::AuthUser,
    pub tenant: TenantContext,
    /// Key of the user's role node (record visibility only), if any.
    pub role_key: Option<String>,
    pub capabilities: Arc<CapabilitySet>,
    /// Keys of the modules the tenant is licensed for, sorted (T35).
    pub modules: Arc<Vec<String>>,
    /// Set while an administrator is acting as `user` ("Ver como", login-as L4): who he is and
    /// which session. Present only after the view was validated against the database for THIS
    /// request; `tenant` then carries him as the impersonator of everything the request writes.
    pub acting_admin: Option<ActingAdmin>,
}

/// The administrator behind a "Ver como" request.
#[derive(Debug, Clone)]
pub struct ActingAdmin {
    pub id: uuid::Uuid,
    pub display_name: String,
    /// The `login_as_sessions` row of the view.
    pub session_id: uuid::Uuid,
}

impl Principal {
    /// `Ok` when the user has `action` on the resource; `403 FORBIDDEN` naming the missing
    /// capability otherwise.
    pub fn require(
        &self,
        resource_type: ResourceType,
        key: &str,
        action: Action,
    ) -> Result<(), ApiError> {
        require(&self.capabilities, resource_type, key, action)
    }
}

fn require(
    capabilities: &CapabilitySet,
    resource_type: ResourceType,
    key: &str,
    action: Action,
) -> Result<(), ApiError> {
    if capabilities.allows(resource_type, key, action) {
        return Ok(());
    }
    let missing = Grant {
        resource_type,
        resource_key: key.to_string(),
        actions: ActionMask::of(&[action]),
    };
    Err(ApiError::forbidden(format!(
        "missing capability {}",
        missing.render().join("")
    )))
}

/// Like [`Principal`] but also served while the user must still change a temporary password
/// (S29). Only `/me` and the change-password route use it: every other route takes
/// [`Principal`], which answers 403 `PASSWORD_CHANGE_REQUIRED` until the password is replaced.
pub struct SessionPrincipal(pub Principal);

impl FromRequestParts<AppState> for SessionPrincipal {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        load_principal(parts, state).await.map(Self)
    }
}

impl FromRequestParts<AppState> for Principal {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = load_principal(parts, state).await?;
        // The administrator who views as a person with a temporary password must be able to see
        // what the person will see (login-as S2): only the person's own session is locked.
        if principal.user.must_change_password && principal.acting_admin.is_none() {
            return Err(ApiError::password_change_required());
        }
        Ok(principal)
    }
}

async fn load_principal(parts: &mut Parts, state: &AppState) -> Result<Principal, ApiError> {
    if let Some(loaded) = parts.extensions.get::<Principal>() {
        return Ok(loaded.clone());
    }
    let auth = AuthUser::from_request_parts(parts, state).await?;
    let internal = |e: &vantegrate_core_store::StoreError| ApiError::internal(e);
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let found = tx
        .find_session_user(auth.user_id, auth.session_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|s| s.user.is_active)
        .ok_or_else(|| ApiError::unauthorized("User not found"))?;
    // Same lookup, no extra query: a token of an ended or revoked session is dead.
    crate::auth::ensure_session_valid(&auth, &found)?;
    let user = found.user;
    let role_key = tx
        .find_user_role_key(user.id)
        .await
        .map_err(|e| internal(&e))?;
    let capabilities = tx
        .effective_capabilities(user.id)
        .await
        .map_err(|e| internal(&e))?;
    // "Ver como": the token's actor claims are only a pointer, validated again on every request.
    let (acting_admin, tenant) = match &auth.acting {
        Some(acting) => {
            let admin =
                crate::login_as::validate_view(&mut tx, acting, &user, &capabilities).await?;
            let tenant = auth.tenant.clone().with_impersonator(admin.id);
            (Some(admin), tenant)
        }
        None => (None, auth.tenant.clone()),
    };
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    drop(tx); // read-only: nothing to commit
    let principal = Principal {
        user,
        tenant,
        role_key,
        capabilities: Arc::new(capabilities),
        modules: Arc::new(modules),
        acting_admin,
    };
    parts.extensions.insert(principal.clone());
    Ok(principal)
}

/// The [`Principal`] of an n8n agent call (S8): the active user named by `X-Agent-Session-User`,
/// loaded exactly like a session request loads it (role, effective capabilities through its
/// permission sets and groups, licences), so the same capability and field-level checks apply to
/// what the agent writes. `None` when the id is not an active user of the tenant.
pub(crate) async fn agent_principal(
    tx: &mut vantegrate_core_store::TenantTx,
    tenant: &TenantContext,
    user_id: uuid::Uuid,
) -> Result<Option<Principal>, ApiError> {
    let internal = |e: &vantegrate_core_store::StoreError| ApiError::internal(e);
    let Some(user) = tx
        .find_user_by_id(user_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
    else {
        return Ok(None);
    };
    let role_key = tx
        .find_user_role_key(user.id)
        .await
        .map_err(|e| internal(&e))?;
    let capabilities = tx
        .effective_capabilities(user.id)
        .await
        .map_err(|e| internal(&e))?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    Ok(Some(Principal {
        user,
        tenant: tenant.clone(),
        role_key,
        capabilities: Arc::new(capabilities),
        modules: Arc::new(modules),
        acting_admin: None,
    }))
}

/// A capability a route demands, as a type (extractors cannot take values).
pub trait Requirement {
    const RESOURCE_TYPE: ResourceType;
    const KEY: &'static str;
    const ACTION: Action;
}

/// `setup:manage`: the admin capability (S23).
pub struct SetupManage;

impl Requirement for SetupManage {
    const RESOURCE_TYPE: ResourceType = ResourceType::Setup;
    const KEY: &'static str = SETUP_KEY;
    const ACTION: Action = Action::Manage;
}

/// `tool.chat-folders:execute`: writing the chat folder administration, besides `setup:manage`.
pub struct ChatFoldersWrite;

impl Requirement for ChatFoldersWrite {
    const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
    const KEY: &'static str = TOOL_CHAT_FOLDERS;
    const ACTION: Action = Action::Execute;
}

/// `tool.bot-environment:execute`: writing the bot environment, besides `setup:manage`.
pub struct BotEnvironmentWrite;

impl Requirement for BotEnvironmentWrite {
    const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
    const KEY: &'static str = TOOL_BOT_ENVIRONMENT;
    const ACTION: Action = Action::Execute;
}

/// `tool.assistant-runtime:execute`: writing the assistant runtime configs, besides `setup:manage`.
pub struct AssistantRuntimeWrite;

impl Requirement for AssistantRuntimeWrite {
    const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
    const KEY: &'static str = TOOL_ASSISTANT_RUNTIME;
    const ACTION: Action = Action::Execute;
}

/// Asks the database again, inside the transaction that is about to write, whether the actor
/// still holds the requirement `R` (and `setup:manage`): the extractor's answer is from before
/// the transaction began, and a revocation in between must not let the write through.
pub async fn recheck<R: Requirement>(tx: &mut TenantTx, actor: uuid::Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| ApiError::internal(&e))?;
    require(
        &caps,
        SetupManage::RESOURCE_TYPE,
        SetupManage::KEY,
        SetupManage::ACTION,
    )?;
    require(&caps, R::RESOURCE_TYPE, R::KEY, R::ACTION)
}

/// Route guard: extracts only when the [`Principal`] has the capability `R` (else 401/403).
/// Reuses the principal already loaded for this request.
pub struct RequireCapability<R: Requirement> {
    pub principal: Principal,
    _requirement: PhantomData<R>,
}

impl<R: Requirement + Send + Sync> FromRequestParts<AppState> for RequireCapability<R> {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = Principal::from_request_parts(parts, state).await?;
        principal.require(R::RESOURCE_TYPE, R::KEY, R::ACTION)?;
        Ok(Self {
            principal,
            _requirement: PhantomData,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use vantegrate_core_types::grants::parse_permission;

    fn caps(keys: &[&str]) -> CapabilitySet {
        CapabilitySet::from_grants(keys.iter().map(|k| parse_permission(k).unwrap()))
    }

    #[test]
    fn setup_manage_is_the_admin_capability() {
        let check = |c: &CapabilitySet| {
            require(
                c,
                SetupManage::RESOURCE_TYPE,
                SetupManage::KEY,
                SetupManage::ACTION,
            )
        };
        check(&caps(&["setup:manage"])).unwrap();
        let err = check(&caps(&["orders:modify_all", "tool.x:execute"])).unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.code, "FORBIDDEN");
        assert_eq!(err.detail, "missing capability setup:manage");
        assert!(check(&caps(&[])).is_err());
    }

    #[test]
    fn require_checks_the_exact_resource_type_and_action() {
        let c = caps(&["orders:read", "customers.phone:edit"]);
        require(&c, ResourceType::Object, "orders", Action::Read).unwrap();
        require(&c, ResourceType::Field, "customers.phone", Action::Edit).unwrap();
        for (t, k, a) in [
            (ResourceType::Object, "orders", Action::Edit),
            (ResourceType::Object, "customers", Action::Read),
            (ResourceType::Field, "orders", Action::Read),
        ] {
            assert_eq!(
                require(&c, t, k, a).unwrap_err().status,
                StatusCode::FORBIDDEN
            );
        }
        let err = require(&c, ResourceType::Tab, "sellium.chat", Action::Visible).unwrap_err();
        assert_eq!(err.detail, "missing capability tab.sellium.chat:visible");
    }
}
