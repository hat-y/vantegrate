-- T9b1: role CRUD. The app role may now write the role tree and keep its closure in sync
-- (`TenantTx::insert_role` / `move_role` / `delete_role`, one per-tenant lock); nothing else new.
-- `roles`: full DML. `role_ancestors`: no UPDATE, because a move deletes and re-inserts the
-- affected pairs. `profiles` and every other RBAC table stay as they were (S19: minimum grants).
GRANT INSERT, UPDATE, DELETE ON roles TO vantegrate_app;
GRANT INSERT, DELETE ON role_ancestors TO vantegrate_app;
