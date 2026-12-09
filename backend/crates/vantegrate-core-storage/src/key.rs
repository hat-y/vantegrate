//! Tenant-scoped object keys. A key is `<tenant_id>/<module>/<uuidv7>` and is always generated
//! here: no caller-supplied path ever reaches the provider. [`ObjectKey::parse`] re-validates a
//! stored key and every store operation checks it against the caller's [`Scope`].

use std::fmt;

use uuid::Uuid;
use vantegrate_core_types::modules::is_module_key;

use crate::StorageError;

/// Whose objects an operation touches: one tenant and one licensed module key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Scope {
    tenant_id: Uuid,
    module: &'static str,
}

impl Scope {
    /// `module` must be one of `vantegrate_core_types::modules::MODULE_KEYS`.
    pub fn new(tenant_id: Uuid, module: &'static str) -> Result<Self, StorageError> {
        if !is_module_key(module) {
            return Err(StorageError::InvalidKey);
        }
        Ok(Self { tenant_id, module })
    }

    pub fn tenant_id(&self) -> Uuid {
        self.tenant_id
    }

    pub fn module(&self) -> &'static str {
        self.module
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectKey {
    tenant_id: Uuid,
    module: String,
    object_id: Uuid,
}

impl ObjectKey {
    /// A fresh key (UUIDv7 object id) under the scope's tenant and module.
    pub fn generate(scope: &Scope) -> Self {
        Self {
            tenant_id: scope.tenant_id,
            module: scope.module.to_owned(),
            object_id: Uuid::now_v7(),
        }
    }

    /// Parses the canonical form only (lowercase hyphenated UUIDs, known module).
    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        let mut parts = raw.split('/');
        let (Some(tenant), Some(module), Some(object), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(StorageError::InvalidKey);
        };
        let tenant_id = Uuid::parse_str(tenant).map_err(|_| StorageError::InvalidKey)?;
        let object_id = Uuid::parse_str(object).map_err(|_| StorageError::InvalidKey)?;
        if !is_module_key(module)
            || tenant_id.to_string() != tenant
            || object_id.to_string() != object
        {
            return Err(StorageError::InvalidKey);
        }
        Ok(Self {
            tenant_id,
            module: module.to_owned(),
            object_id,
        })
    }

    pub fn tenant_id(&self) -> Uuid {
        self.tenant_id
    }

    pub fn module(&self) -> &str {
        &self.module
    }

    pub fn object_id(&self) -> Uuid {
        self.object_id
    }

    /// Fails with `InvalidKey` unless the key lives under exactly this tenant and module.
    pub(crate) fn ensure_in(&self, scope: &Scope) -> Result<(), StorageError> {
        if self.tenant_id == scope.tenant_id && self.module == scope.module {
            Ok(())
        } else {
            Err(StorageError::InvalidKey)
        }
    }
}

impl fmt::Display for ObjectKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}/{}", self.tenant_id, self.module, self.object_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_keys_are_tenant_prefixed_uuidv7_and_parse_back() {
        let tenant = Uuid::now_v7();
        let scope = Scope::new(tenant, "media").unwrap();
        let key = ObjectKey::generate(&scope);
        let text = key.to_string();
        assert!(text.starts_with(&format!("{tenant}/media/")), "{text}");
        assert_eq!(key.object_id().get_version_num(), 7);
        assert_eq!(ObjectKey::parse(&text).unwrap(), key);
    }

    #[test]
    fn parse_rejects_traversal_extra_segments_unknown_modules_and_non_canonical_ids() {
        let t = Uuid::now_v7();
        let o = Uuid::now_v7();
        for bad in [
            String::new(),
            format!("{t}/media"),
            format!("{t}/media/{o}/extra"),
            format!("{t}/../{o}"),
            format!("{t}/nope/{o}"),
            format!("{t}/media/../{o}"),
            format!("{}/media/{o}", t.to_string().to_uppercase()),
            format!("{}/media/{o}", t.simple()),
            format!("/{t}/media/{o}"),
        ] {
            assert_eq!(
                ObjectKey::parse(&bad),
                Err(StorageError::InvalidKey),
                "{bad}"
            );
        }
    }

    #[test]
    fn a_key_outside_the_scope_is_refused() {
        let scope = Scope::new(Uuid::now_v7(), "media").unwrap();
        let other_tenant = ObjectKey::generate(&Scope::new(Uuid::now_v7(), "media").unwrap());
        let other_module = ObjectKey::generate(&Scope::new(scope.tenant_id(), "arconte").unwrap());
        assert_eq!(
            other_tenant.ensure_in(&scope),
            Err(StorageError::InvalidKey)
        );
        assert_eq!(
            other_module.ensure_in(&scope),
            Err(StorageError::InvalidKey)
        );
        assert_eq!(ObjectKey::generate(&scope).ensure_in(&scope), Ok(()));
    }

    #[test]
    fn scope_refuses_an_unknown_module() {
        assert_eq!(
            Scope::new(Uuid::now_v7(), "nope"),
            Err(StorageError::InvalidKey)
        );
    }
}
