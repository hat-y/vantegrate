//! Bringing products and customers into Sellium from a file (sellium-excel S2-S6).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// One sheet of the file. `tooLarge`: more than 10.000 rows or 100 columns, it cannot be taken.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportSheetDto {
    pub name: String,
    /// Data rows under the header of the chosen sheet, rows with something in the others.
    pub rows: u32,
    #[serde(rename = "tooLarge")]
    pub too_large: bool,
}

/// One column of the chosen sheet and the field it was recognised as (`null`: not brought in).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportColumnDto {
    pub index: u32,
    pub header: String,
    pub samples: Vec<String>,
    pub field: Option<String>,
}

/// A field a column can be, among those the person may write. `kind` is `text`, `number`,
/// `money`, `date`, `boolean`, `picklist` or `category`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportTargetDto {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub required: bool,
    /// Options of a picklist, as they are shown.
    pub options: Vec<String>,
    /// Existing records are found by this field.
    pub matches: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportDto {
    pub id: String,
    /// `Product` or `Customer`.
    pub object: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
    /// `draft`, `saved` or `undone`.
    pub status: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
    /// Empty once saved.
    pub sheets: Vec<ImportSheetDto>,
    pub sheet: u32,
    /// Row number (from 1) of the column titles.
    #[serde(rename = "headerRow")]
    pub header_row: u32,
    pub columns: Vec<ImportColumnDto>,
    pub targets: Vec<ImportTargetDto>,
    /// `update` or `skip`.
    #[serde(rename = "onExisting")]
    pub on_existing: String,
    /// Products without a code are found by their name; absent when not.
    #[serde(
        rename = "matchByName",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub match_by_name: Option<bool>,
    /// Some product row has no code, so that choice can be offered; absent when not.
    #[serde(
        rename = "matchByNameApplies",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub match_by_name_applies: Option<bool>,
    pub result: Option<ImportResultDto>,
    pub undo: Option<ImportUndoDto>,
}

/// `PATCH …/imports/{id}`: absent members stay. `mapping` replaces the whole mapping, by column
/// index. Changing `sheet` or `headerRow` recognises the columns again and drops corrections.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportSetupRequest {
    pub sheet: Option<u32>,
    #[serde(rename = "headerRow")]
    pub header_row: Option<u32>,
    #[typeshare(typescript(type = "Record<string, string | null>"))]
    pub mapping: Option<BTreeMap<String, Option<String>>>,
    #[serde(rename = "onExisting")]
    pub on_existing: Option<String>,
    /// Products only.
    #[serde(rename = "matchByName")]
    pub match_by_name: Option<bool>,
}

/// One problem of a row: which column, what it says and how to fix it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportProblemDto {
    pub field: Option<String>,
    pub column: String,
    pub value: String,
    pub message: String,
}

/// `action` is `new`, `update`, `unchanged`, `skip`, `problem` or `leftOut`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportRowDto {
    pub row: u32,
    pub action: String,
    /// The texts of the row by field.
    #[typeshare(typescript(type = "Record<string, string>"))]
    pub values: BTreeMap<String, String>,
    pub problems: Vec<ImportProblemDto>,
    /// Values that are saved as said but read two ways; absent when none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<ImportProblemDto>>,
}

#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportSummaryDto {
    pub total: u32,
    pub new: u32,
    pub update: u32,
    pub unchanged: u32,
    pub skipped: u32,
    pub problems: u32,
    #[serde(rename = "leftOut")]
    pub left_out: u32,
    /// New or updated rows with warnings; absent when none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warnings: Option<u32>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportCategoryDto {
    pub name: String,
    pub rows: u32,
}

/// `GET …/imports/{id}/review`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportReviewDto {
    pub summary: ImportSummaryDto,
    /// Categories the file names and do not exist; they are created only on confirmation.
    #[serde(rename = "newCategories")]
    pub new_categories: Vec<ImportCategoryDto>,
    pub rows: Vec<ImportRowDto>,
    pub page: u32,
    #[serde(rename = "pageSize")]
    pub page_size: u32,
    /// Rows of the asked filter.
    #[serde(rename = "totalRows")]
    pub total_rows: u32,
    /// What concerns the whole file (a required column that is not mapped).
    pub problems: Vec<String>,
    /// New or updated rows without a code (customers: without identification nor e-mail);
    /// absent when none.
    #[serde(
        rename = "withoutCode",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub without_code: Option<u32>,
}

/// `PATCH …/imports/{id}/rows/{row}`: a `null` value empties the cell.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportRowRequest {
    #[typeshare(typescript(type = "Record<string, string | null>"))]
    pub values: Option<BTreeMap<String, Option<String>>>,
    #[serde(rename = "leftOut")]
    pub left_out: Option<bool>,
}

/// `POST …/imports/{id}/confirm`. `expectedNew` and `expectedUpdate` are the figures the person
/// saw; if they changed, nothing is saved.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportConfirmRequest {
    #[serde(rename = "createCategories", default)]
    pub create_categories: bool,
    #[serde(rename = "leaveOutProblems", default)]
    pub leave_out_problems: bool,
    #[serde(rename = "expectedNew")]
    pub expected_new: u32,
    #[serde(rename = "expectedUpdate")]
    pub expected_update: u32,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportResultDto {
    pub created: u32,
    pub updated: u32,
    pub unchanged: u32,
    pub skipped: u32,
    /// Rows not brought in: left out or with problems; the problems file holds them.
    #[serde(rename = "leftOut")]
    pub left_out: u32,
    #[serde(rename = "categoriesCreated")]
    pub categories_created: u32,
    #[serde(rename = "savedAt")]
    pub saved_at: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportLeftAloneDto {
    pub row: u32,
    pub name: String,
    pub reason: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportUndoDto {
    /// What the load created, now in the bin.
    pub deleted: u32,
    /// What it updated, back as it was.
    pub restored: u32,
    #[serde(rename = "leftAlone")]
    pub left_alone: Vec<ImportLeftAloneDto>,
}

/// One finished load of the person, as listed. It can be opened until `expiresAt`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportListItemDto {
    pub id: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
    /// `saved` or `undone`.
    pub status: String,
    #[serde(rename = "savedAt")]
    pub saved_at: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
    pub created: u32,
    pub updated: u32,
}

/// `GET …/imports?object=`: newest saved first, at most 100.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportListDto {
    pub items: Vec<ImportListItemDto>,
}
