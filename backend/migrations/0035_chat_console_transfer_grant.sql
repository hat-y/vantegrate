-- Chat console permissions. (1) S5: assigning a conversation moves from the send tool to its own tool,
-- `tool.chat-console-transfer:execute`. Every permission set that let its holders send (and every
-- set that manages setup, which already gets all console tools) keeps the ability to assign, so no
-- operator loses it. (2) S3: the console tab is now shown by `tool.chat-console-read:execute`, so every set
-- that holds the tab grant `tab:sellium.chat-console` (visible bit 128) also gets the read tool and
-- keeps its access. Idempotent: ON CONFLICT DO NOTHING never widens or duplicates a grant.

-- UUIDv7 (RFC 9562) in SQL, for data migrations (AGENTS.md rule 4: ids are v7; the store makes them
-- in Rust, SQL had no generator and Postgres 17 has no uuidv7()). Layout: 48-bit unix time in
-- milliseconds, then random bits with the version nibble set to 7 and the variant bits to 10.
-- gen_random_uuid() is the entropy source (core since PG 13, no extension). Kept for future data
-- migrations; the app never calls it.
CREATE FUNCTION public.gen_uuid_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE AS $$
    SELECT encode(
        set_byte(
            set_byte(
                overlay(
                    uuid_send(gen_random_uuid())
                    PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                    FROM 1 FOR 6),
                6, (get_byte(uuid_send(gen_random_uuid()), 6) & 15) | 112),
            8, (get_byte(uuid_send(gen_random_uuid()), 8) & 63) | 128),
        'hex')::uuid
$$;

-- @backfill
-- (the tests run everything below the marker line; the helper above needs the migrator role)
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the tenants
-- and set `app.tenant_id` for each one, exactly as 0016 does. 1024 is the execute bit of a tool.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'chat-console-transfer', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND ((g.resource_type = 'tool' AND g.resource_key = 'chat-console-send'
                      AND (g.actions_mask & 1024) = 1024)
                     OR g.resource_type = 'setup'))
        ON CONFLICT DO NOTHING;
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), g.tenant_id, g.permission_set_id, 'tool', 'chat-console-read', 1024
        FROM permission_set_grants g
        WHERE g.tenant_id = t AND g.resource_type = 'tab' AND g.resource_key = 'sellium.chat-console'
          AND (g.actions_mask & 128) = 128
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
