-- user-admin follow-up: sessions are closed with a counter, not with a clock.
-- 0056 compared the access token's `iat` (whole seconds) with a timestamp marker; two revocations in
-- the same second, or app/DB clock skew, let a token issued between them survive. Replacement:
-- `users.session_generation` starts at 0 and every "close the sessions" event (administrator closes
-- sessions, deactivation, password reset, confirmed email change) adds exactly one, in the same
-- transaction as the state change. Access tokens carry the generation at issue time in the `sg`
-- claim (no claim = 0) and are refused when `sg < session_generation`; the check rides the user
-- lookup every authenticated request already does. Refresh tokens remember the generation they were
-- issued at (`refresh_tokens.session_generation`) and are refused at rotation the same way, so no
-- clock takes part in any decision.
-- RLS and grants are unchanged: both tables already have FORCE ROW LEVEL SECURITY with the
-- tenant_isolation policy and table-level privileges for the app role (new columns inherit them).
ALTER TABLE users ADD COLUMN session_generation BIGINT NOT NULL DEFAULT 0;
ALTER TABLE refresh_tokens ADD COLUMN session_generation BIGINT NOT NULL DEFAULT 0;
-- Nothing reads the timestamp marker any more: dropped, so it cannot be mistaken for the live
-- mechanism (0056 only ever lived on this branch's databases).
ALTER TABLE users DROP COLUMN sessions_valid_after;
