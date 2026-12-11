//! DTOs of the Arconte side of the chat console (T11/T13 of arconte-os, L11, L19): the console is
//! the Sellium chat console (`/api/chat/*`) in "Arconte mode" (`scope=arconte`, or a tenant with
//! Arconte and no Sellium chat), whose conversations carry at least one Arconte document. The rows
//! add [`ArconteLatestDocument`] and a document count to the chat DTO, the counts add
//! [`ArconteConsoleCounts`]; the cards of a thread come from
//! `GET /api/v1/arconte/conversations/{id}/documents`. Member names are camelCase.

use serde::Serialize;
use typeshare::typeshare;

use crate::arconte_documents::ArconteDocument;

/// Views of the console bar: `all` (todas con documentos), `review` (para revisar), `error` (con
/// error), `approved` (listas para exportar), `mine` (mías: assigned to the caller), `exported`.
pub const VIEWS: [&str; 6] = ["all", "review", "error", "approved", "mine", "exported"];

/// The newest live document of a conversation: what the row's chip shows ("ARC-000147 · En revisión").
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteLatestDocument {
    pub id: String,
    pub code: String,
    /// Status key: `processing`, `review`, `validated`, `approved`, `exported`, `error`.
    pub status: String,
    pub supplier_name: Option<String>,
}

/// Conversations per view of the bar (independent of the list's filters).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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

/// `GET /api/v1/arconte/conversations/{id}/documents`: the documents of the conversation, oldest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteConversationDocuments {
    pub documents: Vec<ArconteDocument>,
}
