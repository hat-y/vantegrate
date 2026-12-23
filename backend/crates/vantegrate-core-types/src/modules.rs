//! Module licences (T35, ADR-0001 D41): the client modules a tenant can be licensed for. The list
//! is closed and mirrors the CHECK constraints of migration 0019; a new module is a new
//! migration plus an entry here.

/// Sellium orders (the Order object actions, T40).
pub const SELLIUM_ORDERS: &str = "sellium-orders";
/// Sellium chat console and n8n chat routes (T41, T42).
pub const SELLIUM_CHAT: &str = "sellium-chat";
/// Assistant runtime (T43).
pub const ASSISTANT_RUNTIME: &str = "assistant-runtime";
/// Arconte (T39).
pub const ARCONTE: &str = "arconte";
/// Product media (T45).
pub const MEDIA: &str = "media";
/// VantiOS, the shell copilot. A licence only: it has no app and no tab.
pub const VANTIOS: &str = "vantios";

/// Every module key, sorted (the order `/me` and the store list them in).
pub const MODULE_KEYS: [&str; 6] = [
    ARCONTE,
    ASSISTANT_RUNTIME,
    MEDIA,
    SELLIUM_CHAT,
    SELLIUM_ORDERS,
    VANTIOS,
];

/// A product Vantegrate offers that has no app, module, tab or screen here yet: a catalogue entry
/// for «Apps de la empresa» and nothing else (setup-vantegrate-look T24). This is the one source
/// of its name and description. Only Vantegrate contracts a product (L33), from the tenant file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OfferedProduct {
    pub slug: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    /// The licence that contracts it; `None` while it cannot be contracted.
    pub module_key: Option<&'static str>,
}

pub const OFFERED_PRODUCTS: [OfferedProduct; 1] = [OfferedProduct {
    slug: "revio",
    label: "Revio",
    description: "Campañas salientes por WhatsApp: carritos abandonados, reactivación de clientes y cobranza.",
    module_key: None,
}];

pub fn is_module_key(key: &str) -> bool {
    MODULE_KEYS.contains(&key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn module_keys_are_closed_and_sorted() {
        let mut sorted = MODULE_KEYS;
        sorted.sort_unstable();
        assert_eq!(sorted, MODULE_KEYS);
        for key in MODULE_KEYS {
            assert!(is_module_key(key), "{key}");
        }
        for bad in ["", "Arconte", "arconte ", "sellium", "bogus"] {
            assert!(!is_module_key(bad), "{bad:?}");
        }
    }
}
