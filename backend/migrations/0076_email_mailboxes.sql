-- Email intake (odd/tasks/email-intake.md, T3, S1-S5, S8-S11, S13): each client has several
-- mailboxes, each with its own purpose (today only `arconte`: the attachments go to Arconte), its
-- own address (optional: the client forwards its mail to the mailbox's alias in the platform's
-- global inbox) and its own limits under the platform's ceilings. n8n only transports the raw mail;
-- the backend decides everything from the recipient, never from the sender.
--
-- 1. `email_mailboxes`: one row per mailbox. `key` identifies it in the tenant and is part of its
--    alias (`<local>+<tenant slug>.<key>@<domain>`); `own_address` is stored lowercase and is unique
--    across ALL tenants (a recipient resolves to exactly one mailbox). No secret is stored here:
--    the mail arrives by forwarding (the IMAP/OAuth credential is the next delivery).
-- 2. `email_messages`: the recent-mail list of a mailbox ("Últimos correos"): sender, subject,
--    result, discarded attachments, forwarding-confirmation code. Never the body or the file.
--    One row per (mailbox, message-id): a retry updates it, it never lists a mail twice. Deleting a
--    mailbox removes its list; the Arconte documents it created stay.
-- 3. `resolve_email_mailbox_by_address` / `resolve_email_mailbox_by_alias`: the webhook of n8n names
--    only a recipient, so no tenant is known yet. Like `resolve_channel_line` (0027) they are the
--    sanctioned way to cross tenants: exact values, ACTIVE tenants only, they return the tenant slug
--    and the mailbox id and nothing else. SECURITY DEFINER runs them as the migrator, which the
--    RLS policy of `email_mailboxes` lets through; `search_path` is pinned; PUBLIC cannot execute.
-- 4. Grant `tool.email-mailbox:execute` is a NORMAL grant (same rule as 0069): every permission set
--    holding `setup:manage` (512) receives it (execute bit 1024); only INSERTs missing grants.

CREATE TABLE email_mailboxes (
    id                   UUID PRIMARY KEY,
    tenant_id            UUID NOT NULL REFERENCES tenants (id),
    key                  TEXT NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-]{0,30}$'),
    name                 TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
    purpose              TEXT NOT NULL CHECK (purpose IN ('arconte')),
    own_address          TEXT CHECK (own_address IS NULL
        OR (own_address = lower(own_address) AND char_length(own_address) BETWEEN 3 AND 254)),
    max_attachments      INTEGER NOT NULL CHECK (max_attachments BETWEEN 1 AND 10),
    max_attachment_bytes BIGINT NOT NULL CHECK (max_attachment_bytes BETWEEN 1 AND 4194304),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT email_mailboxes_tenant_key_unique UNIQUE (tenant_id, key),
    CONSTRAINT email_mailboxes_id_tenant_unique UNIQUE (id, tenant_id)
);
-- Global: an own address belongs to one mailbox of one tenant. (A unique index is not filtered by
-- RLS, so a clash with another tenant's address is refused too.)
CREATE UNIQUE INDEX email_mailboxes_own_address_key
    ON email_mailboxes (own_address) WHERE own_address IS NOT NULL;

CREATE TABLE email_messages (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    mailbox_id        UUID NOT NULL,
    message_id        TEXT NOT NULL CHECK (char_length(message_id) BETWEEN 1 AND 998),
    from_address      TEXT NOT NULL CHECK (char_length(from_address) <= 320),
    subject           TEXT NOT NULL CHECK (char_length(subject) <= 300),
    result            TEXT NOT NULL CHECK (result IN ('created', 'ignored')),
    reason            TEXT CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 64),
    documents_created INTEGER NOT NULL DEFAULT 0 CHECK (documents_created >= 0),
    discarded         JSONB NOT NULL DEFAULT '[]'::jsonb,
    confirmation_code TEXT CHECK (confirmation_code IS NULL OR char_length(confirmation_code) <= 32),
    received_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT email_messages_mailbox_message_unique UNIQUE (mailbox_id, message_id),
    FOREIGN KEY (mailbox_id, tenant_id) REFERENCES email_mailboxes (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX email_messages_recent_idx ON email_messages (mailbox_id, received_at DESC, id DESC);

ALTER TABLE email_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_mailboxes FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON email_mailboxes AS PERMISSIVE USING (true) WITH CHECK (true);
-- The migrator (owner, FORCE applies to it) is let through for the two SECURITY DEFINER lookups
-- below, which run as their owner before any tenant context exists (same as channel_lines, 0027).
CREATE POLICY tenant_isolation ON email_mailboxes AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
           OR current_user = 'vantegrate_migrator')
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
           OR current_user = 'vantegrate_migrator');

ALTER TABLE email_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON email_messages AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON email_messages AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants. Mailboxes: identity (tenant, key) never changes; deleting is a real delete.
-- Messages: inserted and refreshed by a retry of the same mail; removed with their mailbox (the
-- cascade runs as the table owner).
GRANT SELECT, INSERT, DELETE ON email_mailboxes TO vantegrate_app;
GRANT UPDATE (name, purpose, own_address, max_attachments, max_attachment_bytes, updated_at)
    ON email_mailboxes TO vantegrate_app;
GRANT SELECT, INSERT ON email_messages TO vantegrate_app;
GRANT UPDATE (from_address, subject, result, reason, documents_created, discarded, confirmation_code)
    ON email_messages TO vantegrate_app;

CREATE FUNCTION resolve_email_mailbox_by_address(p_address TEXT)
RETURNS TABLE (tenant_slug TEXT, mailbox_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT t.slug, mb.id
    FROM public.email_mailboxes AS mb
    JOIN public.tenants AS t ON t.id = mb.tenant_id
    WHERE mb.own_address = lower(p_address) AND t.is_active
$$;
REVOKE ALL ON FUNCTION resolve_email_mailbox_by_address(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_email_mailbox_by_address(TEXT) TO vantegrate_app;

CREATE FUNCTION resolve_email_mailbox_by_alias(p_tenant_slug TEXT, p_key TEXT)
RETURNS TABLE (tenant_slug TEXT, mailbox_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT t.slug, mb.id
    FROM public.email_mailboxes AS mb
    JOIN public.tenants AS t ON t.id = mb.tenant_id
    WHERE t.slug = p_tenant_slug AND mb.key = p_key AND t.is_active
$$;
REVOKE ALL ON FUNCTION resolve_email_mailbox_by_alias(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_email_mailbox_by_alias(TEXT, TEXT) TO vantegrate_app;

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0069 and 0075 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'email-mailbox', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
