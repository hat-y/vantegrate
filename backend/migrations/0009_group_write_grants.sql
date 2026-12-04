-- T9c1: permission set groups, their components and group assignments. The app role gets only
-- the DML the routes use (S19, minimum grants), column-level UPDATE where just some columns
-- change. Muting sets stay SELECT-only until T9c2.
-- Who created / last edited a group (rendered as display names, like permission sets, 0008).
ALTER TABLE permission_set_groups
    ADD COLUMN created_by UUID,
    ADD COLUMN last_modified_by UUID,
    ADD FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by),
    ADD FOREIGN KEY (last_modified_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (last_modified_by);

-- Groups: create, edit label/description, delete (components, muting set + its grants and user
-- assignments go through ON DELETE CASCADE, which runs as the table owner).
GRANT INSERT, DELETE ON permission_set_groups TO vantegrate_app;
GRANT UPDATE (label, description, updated_at, last_modified_by) ON permission_set_groups TO vantegrate_app;
-- Components are added and removed, never changed.
GRANT INSERT, DELETE ON permission_set_group_components TO vantegrate_app;
-- Group assignments: assign (re-assigning updates the expiration), change the expiration, revoke.
GRANT INSERT, DELETE ON user_permission_set_groups TO vantegrate_app;
GRANT UPDATE (expiration_date) ON user_permission_set_groups TO vantegrate_app;
