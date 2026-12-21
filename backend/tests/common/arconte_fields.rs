//! The Arconte document field grants (`arconte_documents.<field>:read|edit`, migration 0078) the
//! fixtures hand out next to the object grants, so a fixture user keeps what the object grant
//! alone used to mean. A test about field security builds its user with the exact grants instead.

/// The 20 editable fields of `arconte_documents.rs` plus `lines`, by API name.
pub(crate) const ARCONTE_FIELDS: [&str; 21] = [
    "documentType",
    "letter",
    "supplierName",
    "supplierForeign",
    "supplierTaxId",
    "buyerName",
    "buyerTaxId",
    "pointOfSale",
    "documentNumber",
    "issueDate",
    "dueDate",
    "paymentTerms",
    "currency",
    "netAmount",
    "nonTaxedAmount",
    "vatAmount",
    "perceptionsAmount",
    "totalAmount",
    "cae",
    "caeDueDate",
    "lines",
];

/// `arconte_documents.<field>:<action>` for every field.
pub(crate) fn field_grants(action: &str) -> Vec<String> {
    ARCONTE_FIELDS
        .iter()
        .map(|f| format!("arconte_documents.{f}:{action}"))
        .collect()
}

/// `grants` plus the field grants that go with `arconte_documents:read` / `:edit`.
pub(crate) fn with_field_grants<S: AsRef<str>>(grants: &[S]) -> Vec<String> {
    let mut all: Vec<String> = grants.iter().map(|g| g.as_ref().to_string()).collect();
    for (object, action) in [
        ("arconte_documents:read", "read"),
        ("arconte_documents:edit", "edit"),
    ] {
        if grants.iter().any(|g| g.as_ref() == object) {
            all.extend(field_grants(action));
        }
    }
    all
}
