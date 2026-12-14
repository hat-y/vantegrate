-- VantiOS model choice is a PLATFORM-ONLY grant (S26): `tool.vantios-models:execute`.
--
-- Capabilities are normally assigned by a tenant's `setup:manage` holders in Permission sets. This
-- one is not: the client does not choose the models VantiOS runs on, Vantegrate does. The API
-- refuses (403 PLATFORM_GRANT) to add or remove it, to assign / re-date / unassign / delete / group
-- a set that holds it; this migration is the second line, in the database, so that a bug or a new
-- route in the application cannot undo it: the app role (`vantegrate_app`, the only role a tenant's
-- request ever runs as) cannot write the grant row nor touch an assignment, group membership or
-- deletion of a set that holds it. The owner role (`vantegrate_migrator`, used by `provision`) can,
-- exactly like module licences (0019: the app role can only read `tenant_modules`).
--
-- Why triggers and not a column/table GRANT: the rows live in the same tables as every other grant
-- (`permission_set_grants`), and the app role must keep writing all the others; a GRANT cannot
-- single out a row, a trigger can. Why not RLS: RLS policies here express tenancy, and a restrictive
-- policy would also have to cover the cascade paths (it does not apply to the owner-run FK actions).
-- Referential actions (deleting a user or a tenant cascades to assignments) run as the table owner,
-- so they are allowed; a set holding the grant cannot be deleted by the app role at all.
--
-- The grant is only ever written by `provision`; no migration gives it to anyone. Nothing existing
-- changes: no row holds the key before this migration (its key is new), so there is nothing to
-- backfill.

CREATE FUNCTION platform_only_grant_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    changed jsonb[] := ARRAY[]::jsonb[];
    r jsonb;
    set_id uuid;
BEGIN
    -- Only the tenant-facing role is restricted; the owner / operator is not.
    IF current_user = 'vantegrate_app' THEN
        -- The rows being written: NEW unless deleting, OLD unless inserting (the other record is
        -- not assigned in a row trigger, so it must not be read).
        IF TG_OP <> 'DELETE' THEN changed := changed || to_jsonb(NEW); END IF;
        IF TG_OP <> 'INSERT' THEN changed := changed || to_jsonb(OLD); END IF;
        FOREACH r IN ARRAY changed LOOP
            IF TG_TABLE_NAME = 'permission_set_grants' THEN
                IF r ->> 'resource_type' = 'tool' AND r ->> 'resource_key' = 'vantios-models' THEN
                    RAISE EXCEPTION 'platform_only_grant: tool.vantios-models:execute is granted by the platform operator only'
                        USING ERRCODE = 'insufficient_privilege';
                END IF;
            ELSE
                -- permission_sets (delete) carries its own id; the other tables point at the set.
                set_id := CASE WHEN TG_TABLE_NAME = 'permission_sets'
                               THEN (r ->> 'id')::uuid
                               ELSE (r ->> 'permission_set_id')::uuid END;
                IF EXISTS (
                    SELECT 1 FROM permission_set_grants g
                    WHERE g.permission_set_id = set_id
                      AND g.resource_type = 'tool' AND g.resource_key = 'vantios-models'
                ) THEN
                    RAISE EXCEPTION 'platform_only_grant: a permission set holding tool.vantios-models:execute is managed by the platform operator only'
                        USING ERRCODE = 'insufficient_privilege';
                END IF;
            END IF;
        END LOOP;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER platform_only_grant_guard BEFORE INSERT OR UPDATE OR DELETE ON permission_set_grants
    FOR EACH ROW EXECUTE FUNCTION platform_only_grant_guard();
CREATE TRIGGER platform_only_grant_guard BEFORE INSERT OR UPDATE OR DELETE ON user_permission_sets
    FOR EACH ROW EXECUTE FUNCTION platform_only_grant_guard();
CREATE TRIGGER platform_only_grant_guard BEFORE INSERT OR UPDATE OR DELETE ON permission_set_group_components
    FOR EACH ROW EXECUTE FUNCTION platform_only_grant_guard();
CREATE TRIGGER platform_only_grant_guard BEFORE DELETE ON permission_sets
    FOR EACH ROW EXECUTE FUNCTION platform_only_grant_guard();
