-- user-admin S2: the administrator changes a person's email; the new address must confirm with a
-- single-use link first. Same table, same rules as the password links (0054): only sha256(token)
-- is stored, one use, expiry, forced RLS (policies unchanged), no DELETE for the app role. The
-- pending address travels in `new_email` and exists only for the `email_change` purpose; it is in
-- canonical form (the same shape the users table enforces), so confirming is one UPDATE.
ALTER TABLE password_tokens DROP CONSTRAINT password_tokens_purpose_check;
ALTER TABLE password_tokens
    ADD CONSTRAINT password_tokens_purpose_check
    CHECK (purpose IN ('invite', 'reset', 'email_change'));

ALTER TABLE password_tokens ADD COLUMN new_email TEXT NULL;
ALTER TABLE password_tokens
    ADD CONSTRAINT password_tokens_new_email_check
    CHECK (
        (purpose = 'email_change') = (new_email IS NOT NULL)
        AND (new_email IS NULL
             OR (new_email ~ '^[ -~]+$' AND new_email = lower(new_email) AND new_email = btrim(new_email)))
    );
