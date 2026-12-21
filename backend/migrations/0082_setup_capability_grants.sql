-- Own grants for three Setup surfaces that only asked `setup:manage` (arconte-fls-followups T8,
-- S9): the administration of chat folders (folders, rules, visibility), the bot environment and
-- the assistant runtime configs. From now on every WRITE of each asks its own grant on top of
-- `setup:manage` (reads are unchanged):
--   * `tool.chat-folders:execute`,
--   * `tool.bot-environment:execute`,
--   * `tool.assistant-runtime:execute`.
-- So no administrator loses what they could do, every permission set that holds `setup:manage`
-- (action 512) receives the three tools (execute, 1024); they stay visible and revocable in
-- Conjuntos de permisos. A set created by hand with `setup:manage` after this migration gets
-- nothing: explicit grants, like 0080.
--
-- INSERT-only like 0068 (a tool has one action bit, so an existing grant already says all there
-- is to say), idempotent (a re-run adds nothing) and tenant-scoped (RLS: `app.tenant_id` is set
-- per tenant and every row carries that tenant's id), one tenant at a time exactly like 0080.

-- @backfill
DO $$
DECLARE
    t uuid;
    k text;
    tools text[] := ARRAY['chat-folders', 'bot-environment', 'assistant-runtime'];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        FOREACH k IN ARRAY tools LOOP
            INSERT INTO permission_set_grants
                (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
            SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', k, 1024
            FROM permission_sets s
            WHERE s.tenant_id = t AND EXISTS (
                SELECT 1 FROM permission_set_grants m
                WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
                  AND m.resource_type = 'setup' AND m.resource_key = 'setup'
                  AND (m.actions_mask & 512) = 512)
            ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;
        END LOOP;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
