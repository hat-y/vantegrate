-- T9b2: permission set CRUD and user assignments. The app role gets only the DML the routes use
-- (S19, minimum grants); groups, muting sets and their grants stay SELECT only until T9c.
-- Who created / last edited a set (TS `createdBy` / `lastModifiedBy`, rendered as display names).
-- `ON DELETE SET NULL (col)` nulls only the user column: the composite key shares `tenant_id`.
ALTER TABLE permission_sets
    ADD COLUMN created_by UUID,
    ADD COLUMN last_modified_by UUID,
    ADD FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by),
    ADD FOREIGN KEY (last_modified_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (last_modified_by);

-- Sets: create, edit the four editable columns, delete (grants, assignments and group components go
-- through the ON DELETE CASCADE foreign keys, which run as the table owner: no extra grant).
GRANT INSERT, DELETE ON permission_sets TO vantegrate_app;
GRANT UPDATE (label, description, updated_at, last_modified_by) ON permission_sets TO vantegrate_app;
-- Grants are replaced wholesale (delete + insert), never updated in place.
GRANT INSERT, DELETE ON permission_set_grants TO vantegrate_app;
-- Assignments: assign (re-assigning updates the expiration), change the expiration, revoke.
GRANT INSERT, DELETE ON user_permission_sets TO vantegrate_app;
GRANT UPDATE (expiration_date) ON user_permission_sets TO vantegrate_app;
