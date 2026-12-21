-- Direct IMAP reading of a client's own mailbox (odd/tasks/email-imap-reader.md, T1, S1, S3-S6):
-- the backend reads the mailbox configured on an `email_mailboxes` row and delivers every new mail
-- through the same `email_intake::ingest` the n8n webhook uses.
--
-- 1. Per-mailbox reader configuration: `imap_enabled`, `imap_host`, `imap_port` (993 by default,
--    TLS only: there is no plaintext or STARTTLS-less mode anywhere), `imap_folder` (INBOX by
--    default) and `imap_credential`, the `provider` key of an `external_credentials` row of the
--    same tenant (auth_type `basic`: username + password / app password). Only the KEY is stored
--    here (S5, rule 8 of AGENTS.md): the secret stays in `external_credentials`, sealed, and the
--    job decrypts it in memory. It is text, not a foreign key: deleting a credential must not be
--    blocked by a mailbox, the reader reports "credential missing" in `imap_last_error` instead.
--    Reading needs an own address (IMAP has no SMTP envelope: the mailbox's own address is the
--    recipient handed to `ingest`), so `imap_enabled` requires `own_address`, a host and a
--    credential.
-- 2. The cursor (S3): `imap_uid_validity` and `imap_last_uid` of the folder. The client's mailbox is
--    never modified (no flags, no moves, no deletes): the reader remembers the last UID it
--    delivered. Both are NULL until the first poll after enabling, which starts from the current
--    highest UID (only mail arriving after connecting is read).
-- 3. Status for the admin: `imap_last_polled_at` and `imap_last_error` (a short, generic message:
--    never a secret nor the server's own text).
-- 4. `imap_poll_lease_until`: one poll per mailbox at a time, across API instances and without
--    holding a transaction open during the network I/O.
--
-- RLS is the one of 0076 (table already forced, policy pair already in place). The app role may
-- update only these columns (config from the admin API, cursor and status from the job); the
-- identity of the mailbox stays immutable.

ALTER TABLE email_mailboxes
    ADD COLUMN imap_enabled          BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN imap_host             TEXT CHECK (imap_host IS NULL
        OR (imap_host ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$')),
    ADD COLUMN imap_port             INTEGER NOT NULL DEFAULT 993
        CHECK (imap_port BETWEEN 1 AND 65535),
    ADD COLUMN imap_folder           TEXT NOT NULL DEFAULT 'INBOX'
        CHECK (char_length(imap_folder) BETWEEN 1 AND 255 AND imap_folder !~ '[[:cntrl:]]'),
    ADD COLUMN imap_credential       TEXT CHECK (imap_credential IS NULL
        OR imap_credential ~ '^[a-z0-9][a-z0-9_-]{0,47}$'),
    ADD COLUMN imap_uid_validity     BIGINT CHECK (imap_uid_validity IS NULL OR imap_uid_validity >= 0),
    ADD COLUMN imap_last_uid         BIGINT CHECK (imap_last_uid IS NULL OR imap_last_uid >= 0),
    ADD COLUMN imap_last_polled_at   TIMESTAMPTZ,
    ADD COLUMN imap_last_error       TEXT CHECK (imap_last_error IS NULL
        OR char_length(imap_last_error) BETWEEN 1 AND 200),
    ADD COLUMN imap_poll_lease_until TIMESTAMPTZ,
    ADD CONSTRAINT email_mailboxes_imap_ready CHECK (NOT imap_enabled
        OR (own_address IS NOT NULL AND imap_host IS NOT NULL AND imap_credential IS NOT NULL)),
    ADD CONSTRAINT email_mailboxes_imap_cursor CHECK ((imap_uid_validity IS NULL) = (imap_last_uid IS NULL));

-- The scheduler asks each tenant for its enabled mailboxes every few seconds.
CREATE INDEX email_mailboxes_imap_enabled_idx ON email_mailboxes (tenant_id) WHERE imap_enabled;

GRANT UPDATE (imap_enabled, imap_host, imap_port, imap_folder, imap_credential,
              imap_uid_validity, imap_last_uid, imap_last_polled_at, imap_last_error,
              imap_poll_lease_until)
    ON email_mailboxes TO vantegrate_app;
