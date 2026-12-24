//! «Ajustar stock» and «Movimientos de stock» of a Product (sellium-records S2, S4, S5).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// `POST /api/v1/sellium/products/{id}/stock-adjustments`. `reason` is `count` (the number there
/// is), `received` (units that came in) or `lost` (broken or lost).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StockAdjustmentRequest {
    pub reason: String,
    #[typeshare(serialized_as = "i32")]
    pub quantity: i64,
    pub note: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StockAdjustmentDto {
    /// The stock left.
    pub quantity: i32,
}

/// One movement. `reason` is `seed`, `confirm`, `cancel`, `rollback`, `adjust`, `count`,
/// `received` or `lost`. `orderId` and `orderNumber` are `null` for an order the caller cannot
/// read.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StockMovementDto {
    pub id: String,
    pub reason: String,
    pub change: i32,
    pub quantity: i32,
    pub note: Option<String>,
    #[serde(rename = "actorName")]
    pub actor_name: Option<String>,
    #[serde(rename = "orderId")]
    pub order_id: Option<String>,
    #[serde(rename = "orderNumber")]
    pub order_number: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

/// `GET /api/v1/sellium/products/{id}/stock-movements`, newest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StockMovementPageDto {
    pub items: Vec<StockMovementDto>,
    /// Pass as `cursor` for the older movements; `null` on the last page.
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
    /// The time zone of the tenant, which the days of the filter are lived in.
    #[serde(rename = "timeZone")]
    pub time_zone: String,
}
