//! The query of `GET /api/v1/objects/:apiName/records` (T10c, TS route 16): parameters, filters,
//! the filter-logic tree, sort and cursor. Pure: no I/O and no SQL (the store builds the SQL from
//! these typed values, so no user text ever reaches a statement).

pub mod cursor;
pub mod filters;
pub mod logic;

#[cfg(test)]
mod tests;

use filters::{MAX_FILTERS, ParsedFilter, parse_filter_params};

/// Why a list query is refused: the TS code and whether it is a 422 (field-level problems) or a
/// 400 (shape of the request).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListError {
    pub code: &'static str,
    pub message: String,
    pub unprocessable: bool,
    /// The query parameter at fault (`limit`), when one is.
    pub param: Option<&'static str>,
}

impl ListError {
    pub fn bad(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            unprocessable: false,
            param: None,
        }
    }

    pub fn unprocessable(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            unprocessable: true,
            ..Self::bad(code, message)
        }
    }

    pub fn param(code: &'static str, param: &'static str, message: impl Into<String>) -> Self {
        Self {
            param: Some(param),
            ..Self::bad(code, message)
        }
    }
}

/// Default and largest page size (TS `RecordListQuerySchema`).
pub const DEFAULT_LIMIT: i64 = 20;
pub const MAX_LIMIT: i64 = 100;
/// Largest `page` of the legacy envelope (as the object list, ADR-0001 D28).
pub const MAX_PAGE: i64 = 1_000_000_000;
/// Most sort keys a request may name (TS `MAX_SORT_KEYS`).
pub const MAX_SORT_KEYS: usize = 5;
/// Longest `q`, in characters (TS).
pub const MAX_SEARCH_CHARS: usize = 200;
/// Longest accepted `cursor` and `filterLogic`, in bytes.
pub const MAX_CURSOR_BYTES: usize = 4096;
pub const MAX_FILTER_LOGIC_BYTES: usize = 1000;

/// The validated parameters of a list request (unknown parameters are ignored, as TS strips them).
#[derive(Debug, Clone, PartialEq)]
pub struct ListParams {
    /// `limit` (cursor mode), falling back to `pageSize`, then 20.
    pub limit: i64,
    /// `pageSize` (legacy mode), default 20.
    pub page_size: i64,
    pub page: i64,
    pub cursor: Option<String>,
    pub legacy: bool,
    pub total: bool,
    /// `deleted=true`: the Recycle Bin (soft-deleted rows, offset envelope).
    pub deleted: bool,
    /// Trimmed `q`, 1-200 characters.
    pub q: Option<String>,
    /// The raw sort keys, `-created_at` when none given.
    pub sort: Vec<String>,
    pub fields: Option<String>,
    pub filters: Vec<ParsedFilter>,
    pub filter_logic: Option<String>,
    /// Raw `productId` (Order list only, validated by the caller).
    pub product_id: Option<String>,
    /// `lowStock=true` (Product list only, checked by the caller): at or under the minimum.
    pub low_stock: bool,
}

/// Percent-decodes one query component (`+` is a space). `None` when the bytes are not UTF-8.
fn decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => {
                let hex = bytes
                    .get(i + 1..i + 3)
                    .and_then(|h| std::str::from_utf8(h).ok());
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(b) => {
                        out.push(b);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8(out).ok()
}

/// The `key=value` pairs of a raw query string, in order and with duplicates. A NUL or bytes that
/// are not UTF-8 is `INVALID_QUERY` (Postgres text cannot hold NUL: it must be a 400, not a 500).
pub fn query_pairs(raw: &str) -> Result<Vec<(String, String)>, ListError> {
    let mut out = Vec::new();
    for part in raw.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        let (Some(k), Some(v)) = (decode(k), decode(v)) else {
            return Err(ListError::bad(
                "INVALID_QUERY",
                "the query string is not valid UTF-8",
            ));
        };
        if k.contains('\0') || v.contains('\0') {
            return Err(ListError::bad(
                "INVALID_QUERY",
                "the query string must not contain NUL characters",
            ));
        }
        out.push((k, v));
    }
    Ok(out)
}

/// The only value of a scalar parameter: a repeated one is refused (TS: an array fails the schema).
fn single<'a>(
    pairs: &'a [(String, String)],
    key: &'static str,
) -> Result<Option<&'a str>, ListError> {
    let mut found = pairs
        .iter()
        .filter(|(k, _)| k == key)
        .map(|(_, v)| v.as_str());
    let first = found.next();
    if found.next().is_some() {
        return Err(ListError::param(
            "VALIDATION_ERROR",
            key,
            format!("{key} must be given once"),
        ));
    }
    Ok(first)
}

fn number(
    pairs: &[(String, String)],
    key: &'static str,
    min: i64,
    max: i64,
) -> Result<Option<i64>, ListError> {
    let Some(raw) = single(pairs, key)? else {
        return Ok(None);
    };
    match raw.parse::<i64>() {
        Ok(n) if (min..=max).contains(&n) && raw.bytes().all(|b| b.is_ascii_digit()) => Ok(Some(n)),
        _ => Err(ListError::param(
            "VALIDATION_ERROR",
            key,
            format!("{key} must be an integer between {min} and {max}"),
        )),
    }
}

impl ListParams {
    /// Validates the pairs of a query string (see [`query_pairs`]). Errors, in TS order: schema
    /// (`VALIDATION_ERROR`, `INVALID_QUERY` for `q`), then filter keys and `filterLogic` syntax.
    pub fn parse(pairs: &[(String, String)]) -> Result<Self, ListError> {
        let limit = number(pairs, "limit", 1, MAX_LIMIT)?;
        let page_size = number(pairs, "pageSize", 1, MAX_LIMIT)?;
        let page = number(pairs, "page", 1, MAX_PAGE)?.unwrap_or(1);
        let legacy = match single(pairs, "legacy")? {
            None => false,
            Some("offset") => true,
            Some(_) => {
                return Err(ListError::param(
                    "VALIDATION_ERROR",
                    "legacy",
                    "legacy must be \"offset\"",
                ));
            }
        };
        // TS: only these spellings count as a boolean; anything else is as if absent.
        let total = matches!(single(pairs, "total")?, Some("true" | "1"));
        let deleted = match single(pairs, "deleted")? {
            None | Some("false" | "0") => false,
            Some("true" | "1") => true,
            Some(_) => {
                return Err(ListError::param(
                    "VALIDATION_ERROR",
                    "deleted",
                    "deleted must be true or false",
                ));
            }
        };
        let low_stock = match single(pairs, "lowStock")? {
            None | Some("false" | "0") => false,
            Some("true" | "1") => true,
            Some(_) => {
                return Err(ListError::param(
                    "VALIDATION_ERROR",
                    "lowStock",
                    "lowStock must be true or false",
                ));
            }
        };
        let q = match single(pairs, "q")? {
            None => None,
            Some(raw) => {
                let q = raw.trim();
                let chars = q.chars().count();
                if chars == 0 {
                    return Err(ListError::bad("INVALID_QUERY", "SEARCH_EMPTY"));
                }
                if chars > MAX_SEARCH_CHARS {
                    return Err(ListError::bad("INVALID_QUERY", "SEARCH_TOO_LONG"));
                }
                Some(q.to_string())
            }
        };
        let sort: Vec<String> = single(pairs, "sort")?
            .unwrap_or("-created_at")
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        if sort.len() > MAX_SORT_KEYS {
            return Err(ListError::param(
                "VALIDATION_ERROR",
                "sort",
                format!("at most {MAX_SORT_KEYS} sort keys are allowed"),
            ));
        }
        let sort = if sort.is_empty() {
            vec!["-created_at".to_string()]
        } else {
            sort
        };
        let cursor = single(pairs, "cursor")?.filter(|c| !c.is_empty());
        if cursor.is_some_and(|c| c.len() > MAX_CURSOR_BYTES) {
            return Err(ListError::bad("INVALID_CURSOR", "cursor is malformed"));
        }
        let filter_logic = single(pairs, "filterLogic")?.filter(|l| !l.is_empty());
        if filter_logic.is_some_and(|l| l.len() > MAX_FILTER_LOGIC_BYTES) {
            return Err(ListError::unprocessable(
                "MALFORMED",
                format!("MALFORMED: filterLogic is longer than {MAX_FILTER_LOGIC_BYTES} bytes"),
            ));
        }
        let filters = parse_filter_params(pairs)?;
        if filters.len() > MAX_FILTERS {
            return Err(ListError::bad(
                "INVALID_QUERY",
                format!("at most {MAX_FILTERS} filters are allowed"),
            ));
        }
        Ok(Self {
            limit: limit.or(page_size).unwrap_or(DEFAULT_LIMIT),
            page_size: page_size.unwrap_or(DEFAULT_LIMIT),
            page,
            cursor: cursor.map(str::to_string),
            legacy,
            total,
            deleted,
            q,
            sort,
            fields: single(pairs, "fields")?.map(str::to_string),
            filters,
            filter_logic: filter_logic.map(str::to_string),
            product_id: single(pairs, "productId")?.map(str::to_string),
            low_stock,
        })
    }
}
