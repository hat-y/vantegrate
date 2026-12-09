//! Public catalog wire types (T44, ADR-0001 D49): the legacy `GET /api/products`,
//! `GET /api/products/{slug}`, `GET /api/categories` and `POST /api/customers/from-agent` shapes
//! that braviktools-front and the n8n workflow read, unchanged. Money is integer cents
//! (`priceCents`); `priceDisplay` is the server-formatted string.

use serde::Serialize;
use typeshare::typeshare;

/// Lifetime of the presigned image URLs in the catalog (T45): long enough for a page view and the
/// browser cache, short enough that a deleted image stops being served soon.
pub const CATALOG_MEDIA_URL_TTL_SECS: u64 = 3600;

/// `{id, name, slug}` of the category a product belongs to.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogCategoryRefDto {
    pub id: String,
    pub name: String,
    pub slug: String,
}

/// Metadata of one live product image (T45, ADR-0001 D62), in upload order. `url` is a presigned
/// GET URL of the image in object storage (valid `CATALOG_MEDIA_URL_TTL_SECS` seconds), additive
/// to the TS shape, which had no way to fetch an image anonymously. Never the bytes.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogMediaDto {
    pub id: String,
    #[serde(rename = "mimeType")]
    pub mime_type: String,
    #[serde(rename = "byteLength")]
    pub byte_length: i32,
    pub width: i32,
    pub height: i32,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub url: String,
    #[serde(rename = "altText", skip_serializing_if = "Option::is_none")]
    pub alt_text: Option<String>,
}

/// One item of `GET /api/products`. `stock` is present only when the product has an inventory row.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogProductItemDto {
    pub id: String,
    pub sku: String,
    pub name: String,
    pub slug: String,
    pub category: CatalogCategoryRefDto,
    #[serde(rename = "shortDescription")]
    pub short_description: String,
    #[serde(rename = "priceCents")]
    #[typeshare(serialized_as = "i32")]
    pub price_cents: i64,
    #[serde(rename = "priceDisplay")]
    pub price_display: String,
    pub currency: String,
    #[serde(rename = "imageKeys")]
    pub image_keys: Vec<String>,
    pub media: Vec<CatalogMediaDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stock: Option<i32>,
}

/// `GET /api/products`: one page.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogProductPageDto {
    pub items: Vec<CatalogProductItemDto>,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
    #[typeshare(serialized_as = "i32")]
    pub page: i64,
    #[serde(rename = "pageSize")]
    #[typeshare(serialized_as = "i32")]
    pub page_size: i64,
}

/// `GET /api/products/{slug}`: the item plus the long description; `status` is always `active`
/// (only active products are public) and `stock` is always present.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogProductDetailDto {
    pub id: String,
    pub sku: String,
    pub name: String,
    pub slug: String,
    pub category: CatalogCategoryRefDto,
    #[serde(rename = "shortDescription")]
    pub short_description: String,
    #[serde(rename = "priceCents")]
    #[typeshare(serialized_as = "i32")]
    pub price_cents: i64,
    #[serde(rename = "priceDisplay")]
    pub price_display: String,
    pub currency: String,
    #[serde(rename = "imageKeys")]
    pub image_keys: Vec<String>,
    pub media: Vec<CatalogMediaDto>,
    #[serde(rename = "longDescription")]
    pub long_description: String,
    pub status: String,
    pub stock: i32,
}

/// One entry of the `GET /api/categories` array (a bare array, as the TS backend answered).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CatalogCategoryDto {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    #[serde(rename = "displayOrder")]
    pub display_order: i32,
    #[serde(rename = "productCount")]
    #[typeshare(serialized_as = "i32")]
    pub product_count: i64,
}

/// `POST /api/customers/from-agent`: 201 when the customer was created, 200 when it existed.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentCustomerDto {
    pub id: String,
    pub name: String,
    pub created: bool,
}
