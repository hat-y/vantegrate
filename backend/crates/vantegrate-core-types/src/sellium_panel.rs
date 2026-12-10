//! `GET /api/v1/sellium/panel` (ui-espanol-inicio S8, S11): the real figures of the Sellium
//! Panel. Every section is `null` when the caller may not see it (module not licensed, missing
//! `read` on the object or the chat tool, object disabled); counts of records only include the
//! records the caller can read (same visibility as the record lists).

use serde::Serialize;
use typeshare::typeshare;

use crate::chat::ChatViewCountsDto;

/// A product at or under its minimum stock.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LowStockItemDto {
    pub id: String,
    pub name: String,
    /// Available stock (the inventory row, else the product's `stock`).
    #[typeshare(serialized_as = "u32")]
    pub available: i64,
    /// The product's "Stock mínimo" (always greater than 0 here).
    #[typeshare(serialized_as = "u32")]
    pub minimum: i64,
}

/// Active products whose available stock is at or under their minimum (a minimum of 0 means
/// "no minimum" and never counts). `items` are the 5 most urgent (lowest stock first).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LowStockDto {
    #[typeshare(serialized_as = "u32")]
    pub count: i64,
    pub items: Vec<LowStockItemDto>,
}

/// `GET /api/v1/sellium/panel` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SelliumPanelDto {
    /// Chat counts of the caller (needs `sellium-chat` and the chat read tool).
    pub chat: Option<ChatViewCountsDto>,
    /// Orders created and not yet confirmed (status `borrador`) the caller can read (needs
    /// `sellium-orders` and `orders:read`).
    #[serde(rename = "ordersToConfirm")]
    #[typeshare(serialized_as = "Option<u32>")]
    pub orders_to_confirm: Option<i64>,
    /// Needs `products:read`.
    #[serde(rename = "lowStockProducts")]
    pub low_stock_products: Option<LowStockDto>,
    /// Live customers the caller can read (needs `customers:read`).
    #[serde(rename = "customersTotal")]
    #[typeshare(serialized_as = "Option<u32>")]
    pub customers_total: Option<i64>,
    /// Live products with status `activo` the caller can read (needs `products:read`).
    #[serde(rename = "productsActive")]
    #[typeshare(serialized_as = "Option<u32>")]
    pub products_active: Option<i64>,
}
