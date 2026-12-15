-- Permission sets managed from the repository (tenant-permissions-sync S2, S3).
--
-- A set declared with `managed = true` in deploy/tenants/<slug>.toml is kept EXACTLY as the file
-- says by `provision` (missing grants added, extra grants removed), and the API refuses to edit
-- its grants or delete it (409 PERMISSION_SET_MANAGED). Only `provision` (the migrator role) writes
-- this column: the app role's column-level UPDATE grants (0008) do not include it, and its INSERT
-- is narrowed below to every other column (a table-level INSERT would let it create a set already
-- managed). RLS unchanged.

ALTER TABLE permission_sets ADD COLUMN managed_by_repo BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN permission_sets.managed_by_repo IS
    'true when deploy/tenants/<slug>.toml declares the set with managed = true: provision syncs its grants exactly and the API refuses grant edits and deletion';

-- Narrow INSERT to the columns the app writes (all but managed_by_repo, which keeps its default).
REVOKE INSERT ON permission_sets FROM vantegrate_app;
GRANT INSERT (id, tenant_id, key, label, description, created_at, updated_at, created_by, last_modified_by)
    ON permission_sets TO vantegrate_app;
