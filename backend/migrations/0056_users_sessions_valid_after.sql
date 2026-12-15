-- user-admin S4/S5: closing someone's sessions must also end the access token they already hold
-- (a stateless JWT valid for 15 minutes). `sessions_valid_after` is a per-user UTC marker set by the
-- database clock when an administrator deactivates the user or closes their sessions, when the
-- user runs logout-all, and when a password reset revokes every session. An access token whose
-- issue time (`iat`, whole seconds) is at or before the marker's second is refused; the check
-- rides the user lookup every authenticated request already does. NULL = never revoked.
-- RLS and grants are unchanged: users already has FORCE ROW LEVEL SECURITY with the
-- tenant_isolation policy and a table-level UPDATE for the app role.
ALTER TABLE users ADD COLUMN sessions_valid_after TIMESTAMPTZ NULL;
