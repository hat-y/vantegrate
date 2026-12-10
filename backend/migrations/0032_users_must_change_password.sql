-- S29 (Salesforce default): a user holding a temporary password must set a new one at the next
-- login. `provision` creates users with the flag set (one-time password printed once); the
-- change-password route (POST /api/v1/auth/password) clears it. `seed-dev` users keep false.
-- RLS and grants are unchanged: users already has tenant isolation and a table-level UPDATE.
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
