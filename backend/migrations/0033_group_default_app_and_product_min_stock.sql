-- ui-espanol-inicio T6 (S10): the initial app of a permission set group. A user lands on the
-- default app of the first of their groups (label order, resolved by `GET /api/v1/auth/me`) that
-- has one. NULL = the group has no default app. The slug must be an app of the SAME tenant: the
-- composite foreign key to (tenant_id, slug) of `meta_apps` (unique, 0017) enforces it, and
-- apps are never deleted by the app role (only deactivated), so ON DELETE SET NULL only
-- matters for the owner role.
ALTER TABLE permission_set_groups
    ADD COLUMN default_app_slug TEXT
        CHECK (default_app_slug ~ '^[a-z][a-z0-9_-]{0,62}$'),
    ADD CONSTRAINT permission_set_groups_default_app_fkey
        FOREIGN KEY (tenant_id, default_app_slug)
        REFERENCES meta_apps (tenant_id, slug) ON DELETE SET NULL (default_app_slug);

-- INSERT is already granted at table level (0009); the column-level UPDATE grant is not.
GRANT UPDATE (default_app_slug) ON permission_set_groups TO vantegrate_app;
