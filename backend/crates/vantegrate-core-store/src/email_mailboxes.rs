//! Email intake storage (migration 0076): the tenant's mailboxes (`email_mailboxes`) and the list of
//! the mail each one received (`email_messages`, never the body). Both tables FORCE row-level
//! security; the one cross-tenant read is [`Store::resolve_email_recipient`]'s pair of SECURITY
//! DEFINER functions, which name a recipient's tenant and mailbox and nothing else.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::email_mailbox::EMAIL_TOOLS;
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::{Store, StoreError, TenantTx, new_id};

const MAILBOX_COLUMNS: &str = "id, key, name, purpose, own_address, max_attachments, \
     max_attachment_bytes, imap_enabled, imap_host, imap_port, imap_folder, imap_credential, \
     imap_last_polled_at, imap_last_error";
/// What the IMAP job needs of an enabled mailbox (the aliases name the `imap_` columns).
const TARGET_COLUMNS: &str = "id, own_address, imap_host AS host, imap_port AS port, \
     imap_folder AS folder, imap_credential AS credential, imap_uid_validity AS uid_validity, \
     imap_last_uid AS last_uid";
const MESSAGE_COLUMNS: &str = "id, received_at, message_id, from_address, subject, result, reason, \
     documents_created, discarded, confirmation_code";

/// A stored mailbox.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct MailboxRow {
    pub id: Uuid,
    pub key: String,
    pub name: String,
    pub purpose: String,
    pub own_address: Option<String>,
    pub max_attachments: i32,
    pub max_attachment_bytes: i64,
    /// IMAP reading (migration 0077): what the admin configured and how the last poll went. The
    /// credential is only the KEY of an external credential, never a secret.
    pub imap_enabled: bool,
    pub imap_host: Option<String>,
    pub imap_port: i32,
    pub imap_folder: String,
    pub imap_credential: Option<String>,
    pub imap_last_polled_at: Option<DateTime<Utc>>,
    pub imap_last_error: Option<String>,
}

/// The IMAP reading configuration an admin writes (already validated).
#[derive(Debug, Clone)]
pub struct ImapConfig<'a> {
    pub enabled: bool,
    pub host: Option<&'a str>,
    pub port: i32,
    pub folder: &'a str,
    pub credential: Option<&'a str>,
}

/// An enabled mailbox as the IMAP job reads it: where to connect, which credential, and the cursor
/// (`None` until the first poll after enabling).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ImapTarget {
    pub id: Uuid,
    pub own_address: String,
    pub host: String,
    pub port: i32,
    pub folder: String,
    pub credential: String,
    pub uid_validity: Option<i64>,
    pub last_uid: Option<i64>,
}

/// A mailbox to create. `own_address` is already normalized (lowercase).
#[derive(Debug, Clone)]
pub struct NewMailbox<'a> {
    pub key: &'a str,
    pub name: &'a str,
    pub purpose: &'a str,
    pub own_address: Option<&'a str>,
    pub max_attachments: i32,
    pub max_attachment_bytes: i64,
}

/// The replaceable part of a mailbox (everything but its key).
#[derive(Debug, Clone)]
pub struct MailboxChanges<'a> {
    pub name: &'a str,
    pub purpose: &'a str,
    pub own_address: Option<&'a str>,
    pub max_attachments: i32,
    pub max_attachment_bytes: i64,
}

/// Why a mailbox could not be written.
#[derive(Debug, thiserror::Error)]
pub enum MailboxWriteError {
    /// The key is already used by another mailbox of the tenant.
    #[error("mailbox key already used")]
    KeyTaken,
    /// The own address belongs to another mailbox (of this or any other tenant).
    #[error("own address already used")]
    AddressTaken,
    /// IMAP reading is on and the write would leave the mailbox without what it needs (an own
    /// address, a host or a credential).
    #[error("IMAP reading needs an own address, a host and a credential")]
    ImapIncomplete,
    #[error(transparent)]
    Store(#[from] StoreError),
}

fn write_error(e: sqlx::Error) -> MailboxWriteError {
    let constraint = e
        .as_database_error()
        .filter(|d| matches!(d.code().as_deref(), Some("23505" | "23514")))
        .and_then(|d| d.constraint().map(str::to_string));
    match constraint.as_deref() {
        Some("email_mailboxes_tenant_key_unique") => MailboxWriteError::KeyTaken,
        Some("email_mailboxes_own_address_key") => MailboxWriteError::AddressTaken,
        Some("email_mailboxes_imap_ready") => MailboxWriteError::ImapIncomplete,
        _ => MailboxWriteError::Store(e.into()),
    }
}

/// A stored line of the recent-mail list.
#[derive(Debug, Clone, PartialEq, FromRow)]
pub struct MessageRow {
    pub id: Uuid,
    pub received_at: DateTime<Utc>,
    pub message_id: String,
    pub from_address: String,
    pub subject: String,
    pub result: String,
    pub reason: Option<String>,
    pub documents_created: i32,
    pub discarded: Value,
    pub confirmation_code: Option<String>,
}

/// A received mail to record (or to refresh when the same message-id arrives again).
#[derive(Debug, Clone)]
pub struct NewMessage<'a> {
    pub mailbox_id: Uuid,
    pub message_id: &'a str,
    pub from_address: &'a str,
    pub subject: &'a str,
    pub result: &'a str,
    pub reason: Option<&'a str>,
    pub documents_created: i32,
    pub discarded: &'a Value,
    pub confirmation_code: Option<&'a str>,
}

/// Who sent a received mail and its subject (what the Arconte inbox shows of an emailed document).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct SenderRow {
    pub mailbox_id: Uuid,
    pub message_id: String,
    pub from_address: String,
    pub subject: String,
}

/// The tenant and mailbox a recipient address names.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ResolvedMailbox {
    pub tenant_slug: String,
    pub mailbox_id: Uuid,
}

impl Store {
    /// Who owns this recipient: the mailbox whose own address it is.
    pub async fn resolve_email_mailbox_by_address(
        &self,
        address: &str,
    ) -> Result<Option<ResolvedMailbox>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT tenant_slug, mailbox_id FROM resolve_email_mailbox_by_address($1)",
        )
        .bind(address)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Who owns this alias of the global inbox (`<local>+<tenant slug>.<key>@...`).
    pub async fn resolve_email_mailbox_by_alias(
        &self,
        tenant_slug: &str,
        key: &str,
    ) -> Result<Option<ResolvedMailbox>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT tenant_slug, mailbox_id FROM resolve_email_mailbox_by_alias($1, $2)",
        )
        .bind(tenant_slug)
        .bind(key)
        .fetch_optional(&self.pool)
        .await?)
    }
}

impl TenantTx {
    /// Grants the email tools to every permission set holding `setup:manage` that does not have
    /// them yet (never widens or narrows an existing grant).
    pub async fn seed_email_mailbox_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in EMAIL_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        Ok(())
    }

    /// The tenant's mailboxes, by key.
    pub async fn list_email_mailboxes(&mut self) -> Result<Vec<MailboxRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MAILBOX_COLUMNS} FROM email_mailboxes WHERE tenant_id = $1 ORDER BY key"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn find_email_mailbox(&mut self, id: Uuid) -> Result<Option<MailboxRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MAILBOX_COLUMNS} FROM email_mailboxes WHERE tenant_id = $1 AND id = $2"
        ))
        .bind(self.tenant_id)
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn insert_email_mailbox(
        &mut self,
        new: &NewMailbox<'_>,
    ) -> Result<MailboxRow, MailboxWriteError> {
        sqlx::query_as(&format!(
            "INSERT INTO email_mailboxes \
             (id, tenant_id, key, name, purpose, own_address, max_attachments, max_attachment_bytes) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {MAILBOX_COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(new.key)
        .bind(new.name)
        .bind(new.purpose)
        .bind(new.own_address)
        .bind(new.max_attachments)
        .bind(new.max_attachment_bytes)
        .fetch_one(&mut **self)
        .await
        .map_err(write_error)
    }

    /// `None` when the tenant has no such mailbox.
    pub async fn update_email_mailbox(
        &mut self,
        id: Uuid,
        changes: &MailboxChanges<'_>,
    ) -> Result<Option<MailboxRow>, MailboxWriteError> {
        sqlx::query_as(&format!(
            "UPDATE email_mailboxes SET name = $3, purpose = $4, own_address = $5, \
             max_attachments = $6, max_attachment_bytes = $7, updated_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2 RETURNING {MAILBOX_COLUMNS}"
        ))
        .bind(self.tenant_id)
        .bind(id)
        .bind(changes.name)
        .bind(changes.purpose)
        .bind(changes.own_address)
        .bind(changes.max_attachments)
        .bind(changes.max_attachment_bytes)
        .fetch_optional(&mut **self)
        .await
        .map_err(write_error)
    }

    /// Deletes a mailbox with its mail list; `false` when the tenant has no such mailbox.
    pub async fn delete_email_mailbox(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let done = sqlx::query("DELETE FROM email_mailboxes WHERE tenant_id = $1 AND id = $2")
            .bind(self.tenant_id)
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    /// The most recent mail of a mailbox, newest first.
    pub async fn list_email_messages(
        &mut self,
        mailbox_id: Uuid,
        limit: i64,
    ) -> Result<Vec<MessageRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM email_messages WHERE tenant_id = $1 AND mailbox_id = $2 \
             ORDER BY received_at DESC, id DESC LIMIT $3"
        ))
        .bind(self.tenant_id)
        .bind(mailbox_id)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Sender and subject of the received mails named by `(mailbox id, message-id)` pairs.
    pub async fn email_senders(
        &mut self,
        wanted: &[(Uuid, String)],
    ) -> Result<Vec<SenderRow>, StoreError> {
        let mailboxes: Vec<Uuid> = wanted.iter().map(|(m, _)| *m).collect();
        let messages: Vec<String> = wanted.iter().map(|(_, m)| m.clone()).collect();
        Ok(sqlx::query_as(
            "SELECT mailbox_id, message_id, from_address, subject FROM email_messages \
             WHERE tenant_id = $1 AND (mailbox_id, message_id) IN \
               (SELECT * FROM unnest($2::uuid[], $3::text[]))",
        )
        .bind(self.tenant_id)
        .bind(&mailboxes)
        .bind(&messages)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Records a received mail; the same message-id in the same mailbox refreshes its result (a
    /// retry never lists the mail twice and keeps its place in the list).
    pub async fn record_email_message(&mut self, new: &NewMessage<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO email_messages \
             (id, tenant_id, mailbox_id, message_id, from_address, subject, result, reason, \
              documents_created, discarded, confirmation_code) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) \
             ON CONFLICT (mailbox_id, message_id) DO UPDATE SET \
             from_address = EXCLUDED.from_address, subject = EXCLUDED.subject, \
             result = EXCLUDED.result, reason = EXCLUDED.reason, \
             documents_created = EXCLUDED.documents_created, discarded = EXCLUDED.discarded, \
             confirmation_code = EXCLUDED.confirmation_code",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(new.mailbox_id)
        .bind(new.message_id)
        .bind(new.from_address)
        .bind(new.subject)
        .bind(new.result)
        .bind(new.reason)
        .bind(new.documents_created)
        .bind(new.discarded)
        .bind(new.confirmation_code)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Writes the IMAP reading configuration of a mailbox and clears its last error.
    /// `reset_cursor` forgets the cursor, so the next poll starts from the folder's current highest
    /// UID (enabling it, or pointing it at another server or folder). `None` when the tenant has
    /// no such mailbox.
    pub async fn set_email_mailbox_imap(
        &mut self,
        id: Uuid,
        config: &ImapConfig<'_>,
        reset_cursor: bool,
    ) -> Result<Option<MailboxRow>, MailboxWriteError> {
        sqlx::query_as(&format!(
            "UPDATE email_mailboxes SET imap_enabled = $3, imap_host = $4, imap_port = $5, \
             imap_folder = $6, imap_credential = $7, imap_last_error = NULL, \
             imap_uid_validity = CASE WHEN $8 THEN NULL ELSE imap_uid_validity END, \
             imap_last_uid = CASE WHEN $8 THEN NULL ELSE imap_last_uid END, \
             updated_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2 RETURNING {MAILBOX_COLUMNS}"
        ))
        .bind(self.tenant_id)
        .bind(id)
        .bind(config.enabled)
        .bind(config.host)
        .bind(config.port)
        .bind(config.folder)
        .bind(config.credential)
        .bind(reset_cursor)
        .fetch_optional(&mut **self)
        .await
        .map_err(write_error)
    }

    /// The tenant's mailboxes with IMAP reading on, by key.
    pub async fn list_email_imap_targets(&mut self) -> Result<Vec<ImapTarget>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {TARGET_COLUMNS} FROM email_mailboxes \
             WHERE tenant_id = $1 AND imap_enabled ORDER BY key"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Whether the tenant has any mailbox with IMAP reading on (what the scheduler asks).
    pub async fn has_email_imap_targets(&mut self) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM email_mailboxes WHERE tenant_id = $1 AND imap_enabled)",
        )
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Takes the poll lease of an enabled mailbox for `lease` and returns it as it is now (cursor
    /// included); `None` when it is disabled, gone, or another poll holds the lease. The lease is
    /// what lets the job run the network I/O with no transaction open and still be the only poll.
    pub async fn claim_email_imap_poll(
        &mut self,
        id: Uuid,
        lease: std::time::Duration,
    ) -> Result<Option<ImapTarget>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE email_mailboxes \
             SET imap_poll_lease_until = clock_timestamp() + make_interval(secs => $3) \
             WHERE tenant_id = $1 AND id = $2 AND imap_enabled \
               AND (imap_poll_lease_until IS NULL OR imap_poll_lease_until < clock_timestamp()) \
             RETURNING {TARGET_COLUMNS}"
        ))
        .bind(self.tenant_id)
        .bind(id)
        .bind(lease.as_secs_f64())
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Records the cursor of a poll: the folder's `uid_validity` and the last UID delivered.
    /// Written only while the mailbox still has the configuration the poll started with (an admin
    /// who repoints it meanwhile keeps the reset cursor); returns whether it was written.
    pub async fn save_email_imap_cursor(
        &mut self,
        target: &ImapTarget,
        uid_validity: i64,
        last_uid: i64,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE email_mailboxes SET imap_uid_validity = $7, imap_last_uid = $8 \
             WHERE tenant_id = $1 AND id = $2 AND imap_enabled \
               AND imap_host = $3 AND imap_port = $4 AND imap_folder = $5 \
               AND imap_credential = $6",
        )
        .bind(self.tenant_id)
        .bind(target.id)
        .bind(&target.host)
        .bind(target.port)
        .bind(&target.folder)
        .bind(&target.credential)
        .bind(uid_validity)
        .bind(last_uid)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() > 0)
    }

    /// Ends a poll: stamps it, stores its (generic) error or clears it, and releases the lease.
    pub async fn finish_email_imap_poll(
        &mut self,
        id: Uuid,
        error: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE email_mailboxes SET imap_last_polled_at = clock_timestamp(), \
             imap_last_error = $3, imap_poll_lease_until = NULL \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(error)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
