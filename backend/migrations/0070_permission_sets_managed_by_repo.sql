-- Permission sets managed from the repository (tenant-permissions-sync S2, S3).
--
-- A set declared with `managed = true` in deploy/tenants/<slug>.toml is kept EXACTLY as the file
-- says by `provision` (missing grants added, extra grants removed), and the API refuses to edit
-- its grants or delete it (409 PERMISSION_SET_MANAGED). Only `provision` (the migrator role) writes
-- this column: the app role's column-level UPDATE grants (0008) do not include it. RLS unchanged.

ALTER TABLE permission_sets ADD COLUMN managed_by_repo BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN permission_sets.managed_by_repo IS
    'true when deploy/tenants/<slug>.toml declares the set with managed = true: provision syncs its grants exactly and the API refuses grant edits and deletion';
