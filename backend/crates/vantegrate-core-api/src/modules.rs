//! Module licences (T35, S31, ADR-0001 D41): [`RequireModule`] is the route guard of a client
//! module, the licence counterpart of `RequireCapability`. A tenant without the module gets
//! `403 MODULE_NOT_LICENSED` (an unlicensed feature's API is refused, like Salesforce), checked
//! right after authentication: put it BEFORE any `RequireCapability` or data access in a handler's
//! arguments (`guard: RequireModule<Arconte>, caps: RequireCapability<...>`) so a tenant without
//! the licence learns nothing from capability or data errors.
//!
//! Order of failures: no/invalid token or unknown/inactive user = 401, module not licensed = 403,
//! then whatever the route checks next.

use std::marker::PhantomData;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use vantegrate_core_types::modules;

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;

/// A module a route demands, as a type (extractors cannot take values).
pub trait ModuleRequirement {
    const KEY: &'static str;
}

macro_rules! module_marker {
    ($(#[$doc:meta])* $name:ident = $key:expr) => {
        $(#[$doc])*
        pub struct $name;
        impl ModuleRequirement for $name {
            const KEY: &'static str = $key;
        }
    };
}

module_marker!(
    /// Sellium orders (T40).
    SelliumOrders = modules::SELLIUM_ORDERS
);
module_marker!(
    /// Sellium chat console and n8n chat routes (T41, T42).
    SelliumChat = modules::SELLIUM_CHAT
);
module_marker!(
    /// Assistant runtime (T43).
    AssistantRuntime = modules::ASSISTANT_RUNTIME
);
module_marker!(
    /// Arconte (T39).
    Arconte = modules::ARCONTE
);
module_marker!(
    /// Product media (T45).
    Media = modules::MEDIA
);

/// `Ok` when `key` is among the tenant's licensed `modules`; `403 MODULE_NOT_LICENSED` otherwise.
pub fn require_module(modules: &[String], key: &str) -> Result<(), ApiError> {
    if modules.iter().any(|m| m == key) {
        Ok(())
    } else {
        Err(ApiError::module_not_licensed(key))
    }
}

/// Route guard: extracts only when the tenant of the [`Principal`] is licensed for module `M`
/// (else 401/403). Reuses the principal already loaded for this request.
pub struct RequireModule<M: ModuleRequirement> {
    pub principal: Principal,
    _module: PhantomData<M>,
}

impl<M: ModuleRequirement + Send + Sync> FromRequestParts<AppState> for RequireModule<M> {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = Principal::from_request_parts(parts, state).await?;
        require_module(&principal.modules, M::KEY)?;
        Ok(Self {
            principal,
            _module: PhantomData,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    fn licensed(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|k| k.to_string()).collect()
    }

    #[test]
    fn a_licensed_module_passes_and_an_unlicensed_one_is_403_module_not_licensed() {
        let modules = licensed(&["arconte", "media"]);
        require_module(&modules, Arconte::KEY).unwrap();
        require_module(&modules, Media::KEY).unwrap();
        let err = require_module(&modules, SelliumChat::KEY).unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.code, "MODULE_NOT_LICENSED");
        assert_eq!(
            err.detail,
            "El módulo 'sellium-chat' no está habilitado para esta empresa"
        );
        assert!(err.errors.is_empty());
        let err = require_module(&[], Arconte::KEY).unwrap_err();
        assert_eq!(err.code, "MODULE_NOT_LICENSED", "no licence at all");
    }

    #[test]
    fn the_markers_name_the_five_known_modules() {
        let keys = [
            Arconte::KEY,
            AssistantRuntime::KEY,
            Media::KEY,
            SelliumChat::KEY,
            SelliumOrders::KEY,
        ];
        assert_eq!(keys, modules::MODULE_KEYS);
    }
}
