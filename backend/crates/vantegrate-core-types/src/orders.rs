//! Order wire types (T57, ADR-0001 D47): an Order is a record of the builtin `Order` object; its
//! lines live in `order_items` and travel next to the record. Money is integer cents.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

/// One line of an order. `unitPriceCents` is the Product price when the line was added.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderLineDto {
    pub id: String,
    #[serde(rename = "productId")]
    pub product_id: String,
    pub qty: i32,
    #[serde(rename = "unitPriceCents")]
    #[typeshare(serialized_as = "i32")]
    pub unit_price_cents: i64,
    /// `qty * unitPriceCents`.
    #[serde(rename = "lineTotalCents")]
    #[typeshare(serialized_as = "i32")]
    pub line_total_cents: i64,
    /// What the line was sold in (frozen like its price).
    pub currency: String,
    /// The product's `Name`; absent when the caller cannot read that product.
    #[serde(
        rename = "productName",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub product_name: Option<String>,
    #[serde(
        rename = "productSku",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub product_sku: Option<String>,
    /// Only `true`: the product is in the recycle bin.
    #[serde(
        rename = "productDeleted",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub product_deleted: Option<bool>,
    /// What there is of the product now; absent without read on its stock field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available: Option<i32>,
}

/// The sum of the lines of one currency.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderCurrencyTotalDto {
    pub currency: String,
    #[serde(rename = "totalCents")]
    #[typeshare(serialized_as = "i32")]
    pub total_cents: i64,
}

/// An Order record (same members as `RecordDto`, `data` holds the read-only `orderNumber` and
/// `status`) plus its lines and their computed total. Returned by `GET`, `POST` and `PATCH` of
/// an Order record and by every order action; the list answers plain records.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OrderDto {
    pub id: String,
    #[serde(rename = "objectId")]
    pub object_id: String,
    pub data: Value,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "deletedAt")]
    pub deleted_at: Option<String>,
    #[serde(rename = "ownerId")]
    pub owner_id: Option<String>,
    #[serde(rename = "lastModifiedBy")]
    pub last_modified_by: Option<String>,
    pub items: Vec<OrderLineDto>,
    /// The one currency of the lines; `null` for an old order that mixes currencies (and for one
    /// without lines).
    pub currency: Option<String>,
    /// One total per currency of the lines, sorted by currency. Amounts of different currencies
    /// are never added.
    pub totals: Vec<OrderCurrencyTotalDto>,
    /// Sum of the line totals, in cents; `null` for a mixed order (read `totals`).
    #[serde(rename = "totalCents")]
    #[typeshare(serialized_as = "Option<i32>")]
    pub total_cents: Option<i64>,
    /// Only `true`: a draft asks for more of some product than there is.
    #[serde(
        rename = "stockShort",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub stock_short: Option<bool>,
    /// The status actions the caller may run on this order now (`confirm`, `ship`, `deliver`,
    /// `cancel`, `rollback`); absent when there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<String>,
}

/// A line to add: an element of `items` on create and the body of the `add-item` action.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderItemInput {
    #[serde(rename = "productId")]
    pub product_id: String,
    pub qty: i32,
}

/// Body of the `set-qty` action: the new quantity of a line of a draft; its price stays.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetOrderItemQtyRequest {
    #[serde(rename = "itemId")]
    pub item_id: String,
    pub qty: i32,
}

/// Body of the `remove-item` action.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoveOrderItemRequest {
    #[serde(rename = "itemId")]
    pub item_id: String,
}

/// One line of the n8n order preview (T58). Money in integer cents, `*Display` es-AR text.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderPreviewItemDto {
    #[serde(rename = "productId")]
    pub product_id: String,
    pub qty: i32,
    pub name: String,
    #[serde(rename = "priceCents")]
    #[typeshare(serialized_as = "i32")]
    pub price_cents: i64,
    #[serde(rename = "priceDisplay")]
    pub price_display: String,
    #[serde(rename = "lineTotalCents")]
    #[typeshare(serialized_as = "i32")]
    pub line_total_cents: i64,
    #[serde(rename = "lineTotalDisplay")]
    pub line_total_display: String,
    #[serde(rename = "stockAvailable")]
    pub stock_available: i32,
    #[serde(rename = "stockOk")]
    pub stock_ok: bool,
}

/// `POST /api/v1/n8n/orders/preview` (T58): what the order would cost and whether the stock
/// covers it; nothing is stored.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderPreviewDto {
    pub currency: String,
    pub items: Vec<OrderPreviewItemDto>,
    #[serde(rename = "subtotalCents")]
    #[typeshare(serialized_as = "i32")]
    pub subtotal_cents: i64,
    #[serde(rename = "subtotalDisplay")]
    pub subtotal_display: String,
    #[serde(rename = "allItemsOk")]
    pub all_items_ok: bool,
    pub warnings: Vec<String>,
}
