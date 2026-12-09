//! RFC 9457 problem details, the single error body of the API (ADR-0001 D2).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

pub const PROBLEM_CONTENT_TYPE: &str = "application/problem+json";

/// One validation failure inside `Problem::errors`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldError {
    /// JSON pointer to the offending member, e.g. `/email`.
    pub pointer: String,
    pub detail: String,
}

/// `application/problem+json` document. `code` is the stable machine-readable extension
/// member kept from the TS baseline (ADR-0001 D2).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Problem {
    #[serde(rename = "type")]
    pub type_uri: String,
    pub title: String,
    pub status: u16,
    pub detail: String,
    pub instance: String,
    #[serde(rename = "traceId")]
    pub trace_id: String,
    pub errors: Vec<FieldError>,
    pub code: String,
}

impl Problem {
    /// `type` URI derived from the stable code: `TENANT_NOT_FOUND` -> `urn:vantegrate:problem:tenant-not-found`.
    pub fn type_for_code(code: &str) -> String {
        format!(
            "urn:vantegrate:problem:{}",
            code.to_ascii_lowercase().replace('_', "-")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_with_rfc9457_member_names() {
        let p = Problem {
            type_uri: Problem::type_for_code("TENANT_NOT_FOUND"),
            title: "Not Found".into(),
            status: 404,
            detail: "unknown tenant".into(),
            instance: "/api/v1/x".into(),
            trace_id: "t-1".into(),
            errors: vec![FieldError {
                pointer: "/email".into(),
                detail: "required".into(),
            }],
            code: "TENANT_NOT_FOUND".into(),
        };
        assert_eq!(
            serde_json::to_value(&p).unwrap(),
            json!({
                "type": "urn:vantegrate:problem:tenant-not-found",
                "title": "Not Found",
                "status": 404,
                "detail": "unknown tenant",
                "instance": "/api/v1/x",
                "traceId": "t-1",
                "errors": [{"pointer": "/email", "detail": "required"}],
                "code": "TENANT_NOT_FOUND"
            })
        );
    }
}
