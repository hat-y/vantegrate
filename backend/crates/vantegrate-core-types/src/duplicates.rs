//! Customers that look repeated (sellium-records S12).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// Another live customer the caller can read. `matches` lists what they share: `email`, `phone`,
/// `identificacion`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomerTwinDto {
    pub id: String,
    pub name: Option<String>,
    pub matches: Vec<String>,
}

/// `GET /api/v1/sellium/customers/{id}/twins`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomerTwinsDto {
    pub items: Vec<CustomerTwinDto>,
}
