//! What one person may see of a stored proposal or tool call (S28). Nothing is removed from the
//! store: whoever reads it, the owner's pending list or a reviewer of conversations, is judged by
//! their own grants at that moment, so rows written before this rule are covered too. A call that
//! names a field the reader may not read is hidden whole: its values cannot be cut out of text
//! reliably.

use vantegrate_core_metadata::builtin;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::arconte_documents::FIELD_KEYS;
use vantegrate_core_types::grants::Action;

use super::model_values;
use crate::arconte_documents::field_allowed as arconte_allowed;
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::error::ApiError;
use crate::orders::ORDER;
use crate::permission_sets::internal;
use crate::records::{field_allowed, may_read};

/// What stands where something was hidden.
pub(super) const HIDDEN: &str = "Oculto: incluye datos que no tenés permiso para ver.";
/// The most objects a tenant's catalogue is read for.
const MAX_OBJECTS: i64 = 500;

struct HiddenObject {
    api_name: String,
    /// The reader cannot open the object at all.
    closed: bool,
    /// How a field the reader may not read shows up in stored text: as a key or as its label.
    needles: Vec<String>,
    /// How a correction of an import asks for one, lowercased: the model writes it its own way.
    asked: Vec<String>,
}

pub(super) struct Reader {
    objects: Vec<HiddenObject>,
    prices: bool,
    arconte: bool,
}

impl Reader {
    pub(super) async fn load(tx: &mut TenantTx, principal: &Principal) -> Result<Self, ApiError> {
        let (rows, _) = tx
            .list_objects(true, MAX_OBJECTS, 0)
            .await
            .map_err(|e| internal(&e))?;
        let mut objects = Vec::new();
        let mut prices = false;
        for object in rows {
            let closed = !may_read(principal, &object);
            let mut fields = field_list(tx, &object, false).await?.items;
            if object.is_system {
                for field in &mut fields {
                    builtin::present(&object.api_name, field);
                }
            }
            let mut needles = Vec::new();
            let mut asked = Vec::new();
            for field in &fields {
                let key = payload_key(&field.api_name);
                if !closed && field_allowed(&principal.capabilities, &object, key, Action::Read) {
                    continue;
                }
                for name in [key.to_string(), model_values::model_key(&fields, field)] {
                    needles.push(format!("\"{name}\":"));
                }
                needles.push(format!("\"name\":\"{}\"", field.label));
                needles.push(format!("{}: ", field.label));
                for name in [key, field.label.as_str()] {
                    asked.push(format!("\"field\":\"{name}\"").to_lowercase());
                }
            }
            if object.api_name == "Product" {
                prices = !closed
                    && field_allowed(&principal.capabilities, &object, "priceCents", Action::Read);
            }
            objects.push(HiddenObject {
                api_name: object.api_name,
                closed,
                needles,
                asked,
            });
        }
        let arconte = FIELD_KEYS
            .iter()
            .all(|f| arconte_allowed(principal, f, Action::Read));
        Ok(Self {
            objects,
            prices,
            arconte,
        })
    }

    /// Whether anything stored of one call of `tool` must be kept from the reader. `pieces` are
    /// its arguments, result, texts and stored proposal.
    pub(super) fn hides(&self, tool: &str, pieces: &[&str]) -> bool {
        if tool.starts_with("arconte.") {
            return !self.arconte;
        }
        let order_tool = tool.starts_with("orders.");
        let import = tool == "sellium.import";
        if !order_tool && !tool.starts_with("records.") && !import {
            return false;
        }
        let names = |api: &str| {
            ["object", "objeto"].iter().any(|key| {
                let named = format!("\"{key}\":\"{api}\"");
                pieces.iter().any(|p| p.contains(&named))
            })
        };
        let order = order_tool || names(ORDER);
        // An order shows its client, its products and what they cost.
        if order
            && !self.prices
            && pieces
                .iter()
                .any(|p| p.contains('$') || p.contains("\"seen\""))
        {
            return true;
        }
        // A call that names no object may be about either.
        const IMPORTED: [&str; 3] = ["Product", "Customer", "Category"];
        let unnamed = import && !IMPORTED.iter().any(|api| names(api));
        let lower: Vec<String> = if import {
            // Long arguments are kept as a text, with its quotes escaped.
            pieces
                .iter()
                .map(|p| p.to_lowercase().replace("\\\"", "\""))
                .collect()
        } else {
            Vec::new()
        };
        self.objects
            .iter()
            .filter(|o| {
                names(&o.api_name)
                    || (order && [ORDER, "Product", "Customer"].contains(&o.api_name.as_str()))
                    || (unnamed && IMPORTED.contains(&o.api_name.as_str()))
            })
            .any(|o| {
                o.closed
                    || o.needles
                        .iter()
                        .any(|n| pieces.iter().any(|p| p.contains(n.as_str())))
                    || o.asked
                        .iter()
                        .any(|n| lower.iter().any(|p| p.contains(n.as_str())))
            })
    }
}
