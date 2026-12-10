//! DTOs of the Arconte console (`/api/v1/arconte/conversations`, T11 of arconte-os, L11): the chat
//! console's conversations that carry at least one Arconte document. Member names are camelCase.

use serde::Serialize;
use typeshare::typeshare;

use crate::arconte_documents::ArconteDocument;
use crate::chat::ChatConversationDto;

/// Views of the console bar: `all` (todas con documentos), `review` (para revisar), `error` (con
/// error), `approved` (listas para exportar), `mine` (mías: assigned to the caller), `exported`.
pub const VIEWS: [&str; 6] = ["all", "review", "error", "approved", "mine", "exported"];

/// The newest live document of a conversation: what the row's chip shows ("ARC-000147 · En revisión").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteLatestDocument {
    pub code: String,
    /// Status key: `processing`, `review`, `validated`, `approved`, `exported`, `error`.
    pub status: String,
    pub supplier_name: Option<String>,
}

/// A conversation of the console (the chat console's own DTO) with its Arconte documents summary.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteConversation {
    pub conversation: ChatConversationDto,
    pub latest_document: ArconteLatestDocument,
    #[typeshare(serialized_as = "i32")]
    pub document_count: i64,
}

/// Conversations per view of the bar (independent of the list's filters).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteConsoleCounts {
    #[typeshare(serialized_as = "i32")]
    pub all: i64,
    #[typeshare(serialized_as = "i32")]
    pub review: i64,
    #[typeshare(serialized_as = "i32")]
    pub error: i64,
    #[typeshare(serialized_as = "i32")]
    pub approved: i64,
    #[typeshare(serialized_as = "i32")]
    pub mine: i64,
    #[typeshare(serialized_as = "i32")]
    pub exported: i64,
}

/// `GET /api/v1/arconte/conversations`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteConversationList {
    pub conversations: Vec<ArconteConversation>,
    /// Pass it as `cursor` for the next page; `null` on the last page.
    pub next_cursor: Option<String>,
    pub counts: ArconteConsoleCounts,
}

/// `GET /api/v1/arconte/conversations/{id}/documents`: the documents of the conversation, oldest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteConversationDocuments {
    pub documents: Vec<ArconteDocument>,
}
