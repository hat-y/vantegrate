-- Who migration 0092 leaves without new standard fields although today they can do as much:
--   * people who read (edit) every earlier field of Order, Customer or Product only by adding
--     permission sets, none of which does on its own (the rule is per set);
--   * people who edit products and read (edit) the price through different sets, for the cost.
-- One row per person and object: the new fields they miss, and whether reading or editing them.
-- What a muting set hides of the new fields is intended and not listed. Run before 0092 it says
-- who will miss them; after, who still does (a later grant takes a person off).
-- Read-only; run with a role that bypasses RLS. It combines sets and muting as the system does.
-- Run on a scratch database with 0001-0091 applied and on a migrated one, each with such people
-- and with none (no rows).
WITH new_fields (object, name) AS (VALUES
    ('Order', 'deliveryDate'), ('Order', 'deliveryMethod'), ('Order', 'deliveryAddress'),
    ('Order', 'paymentMethod'), ('Order', 'paymentStatus'), ('Order', 'origin'),
    ('Order', 'cancelReason'), ('Customer', 'customerType'), ('Customer', 'vatCondition'),
    ('Customer', 'city'), ('Customer', 'province'), ('Customer', 'postalCode'),
    ('Product', 'costCents'), ('Product', 'vatRate'), ('Product', 'unit'), ('Product', 'brand'),
    ('Product', 'barcode')
), objects AS (
    SELECT id, tenant_id, api_name AS object, permission_resource AS resource
    FROM object_definitions
    WHERE is_system AND api_name IN ('Order', 'Customer', 'Product')
), fields AS (
    -- `is_standard` does not exist before 0092, hence through jsonb.
    SELECT o.tenant_id, o.object, o.resource, regexp_replace(f.api_name, '__c$', '') AS name,
           f.is_active, COALESCE(to_jsonb(f) ->> 'is_standard', 'false') = 'true' AS standard
    FROM field_definitions f
    JOIN objects o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
), earlier AS (
    SELECT f.tenant_id, f.object, f.name, f.resource || '.' || f.name AS path
    FROM fields f
    WHERE f.is_active
      AND NOT (f.standard AND (f.object, f.name) IN (SELECT object, name FROM new_fields))
), wanted AS (
    -- The new fields; an object with a field of its own by that name never gets that one.
    SELECT o.tenant_id, o.object, o.resource, n.name, o.resource || '.' || n.name AS path
    FROM new_fields n
    JOIN objects o ON o.object = n.object
    WHERE NOT EXISTS (
        SELECT 1 FROM fields f
        WHERE f.tenant_id = o.tenant_id AND f.object = o.object AND f.name = n.name
          AND NOT f.standard)
), held_sets AS (
    -- Each way a person holds a set: directly, or through a group (which may mute).
    SELECT tenant_id, user_id, permission_set_id AS set_id, NULL::uuid AS group_id
    FROM user_permission_sets
    WHERE expiration_date IS NULL OR expiration_date > now()
    UNION ALL
    SELECT ug.tenant_id, ug.user_id, c.permission_set_id, ug.permission_set_group_id
    FROM user_permission_set_groups ug
    JOIN permission_set_group_components c
      ON c.permission_set_group_id = ug.permission_set_group_id AND c.tenant_id = ug.tenant_id
    WHERE ug.expiration_date IS NULL OR ug.expiration_date > now()
), sources AS (
    SELECT h.* FROM held_sets h
    JOIN users u ON u.id = h.user_id AND u.tenant_id = h.tenant_id AND u.is_active
), grants AS (
    SELECT tenant_id, permission_set_id AS set_id, resource_type AS kind,
           regexp_replace(resource_key, '__c$', '') AS path, bit_or(actions_mask) AS mask
    FROM permission_set_grants
    GROUP BY 1, 2, 3, 4
), muted AS (
    SELECT s.tenant_id, s.permission_set_group_id AS group_id, g.resource_type AS kind,
           regexp_replace(g.resource_key, '__c$', '') AS path, bit_or(g.actions_mask) AS mask
    FROM muting_permission_sets s
    JOIN muting_permission_set_grants g
      ON g.muting_permission_set_id = s.id AND g.tenant_id = s.tenant_id
    GROUP BY 1, 2, 3, 4
), effective AS (
    SELECT s.tenant_id, s.user_id, g.kind, g.path,
           bit_or(g.mask & ~COALESCE(m.mask, 0)) AS mask
    FROM sources s
    JOIN grants g ON g.set_id = s.set_id AND g.tenant_id = s.tenant_id
    LEFT JOIN muted m ON m.group_id = s.group_id AND m.tenant_id = s.tenant_id
        AND m.kind = g.kind AND m.path = g.path
    GROUP BY 1, 2, 3, 4
), people AS (
    SELECT DISTINCT tenant_id, user_id FROM sources
), covers AS (
    -- What the person does today with every earlier field, adding all their sets.
    SELECT p.tenant_id, p.user_id, e.object,
           bool_and(e.name = 'Name' OR (COALESCE(x.mask, 0) & 5) <> 0)
               AND bool_or(e.name <> 'Name' AND (COALESCE(x.mask, 0) & 5) <> 0) AS reads,
           bool_and((COALESCE(x.mask, 0) & 4) <> 0) AS edits
    FROM people p
    JOIN earlier e ON e.tenant_id = p.tenant_id
    LEFT JOIN effective x ON x.tenant_id = p.tenant_id AND x.user_id = p.user_id
        AND x.kind = 'field' AND x.path = e.path
    GROUP BY 1, 2, 3
), administrator AS (
    -- «Administrador del sistema» gets every new field (rule of 0084).
    SELECT s.tenant_id, s.id AS set_id FROM permission_sets s
    JOIN grants g ON g.set_id = s.id AND g.tenant_id = s.tenant_id
        AND g.kind = 'setup' AND g.path = 'setup' AND (g.mask & 512) = 512
    WHERE s."key" = 'system_administrator'
), set_covers AS (
    SELECT s.tenant_id, s.id AS set_id, e.object,
           bool_and(e.name = 'Name' OR (COALESCE(g.mask, 0) & 5) <> 0)
               AND bool_or(e.name <> 'Name' AND (COALESCE(g.mask, 0) & 5) <> 0) AS reads,
           bool_and((COALESCE(g.mask, 0) & 4) <> 0) AS edits
    FROM permission_sets s
    JOIN earlier e ON e.tenant_id = s.tenant_id
    LEFT JOIN grants g ON g.set_id = s.id AND g.tenant_id = s.tenant_id
        AND g.kind = 'field' AND g.path = e.path
    GROUP BY 1, 2, 3
), taken AS (
    -- What a group's muting set hides of the new fields of an object.
    SELECT e.tenant_id, m.group_id, e.object,
           CASE WHEN bool_or(e.name <> 'Name' AND (m.mask & 1) = 1) THEN 1 ELSE 0 END
         + CASE WHEN bool_or((m.mask & 4) = 4) THEN 4 ELSE 0 END AS mask
    FROM muted m
    JOIN earlier e ON e.tenant_id = m.tenant_id AND e.path = m.path
    WHERE m.kind = 'field'
    GROUP BY 1, 2, 3
), per_set AS (
    -- What each held set gives of each new field, by the rule of 0092.
    SELECT s.tenant_id, s.user_id, w.object, w.name,
           CASE
               WHEN a.set_id IS NOT NULL THEN 5 & ~COALESCE(mf.mask, 0)
               WHEN w.name = 'costCents' THEN
                   (CASE WHEN (COALESCE(o.mask, 0) & 4) = 4
                         THEN COALESCE(price.mask, 0) & 5 ELSE 0 END)
                   & ~((COALESCE(mp.mask, 0) & 5)
                       | CASE WHEN (COALESCE(mo.mask, 0) & 4) = 4 THEN 5 ELSE 0 END)
               ELSE (CASE WHEN c.reads THEN 1 ELSE 0 END + CASE WHEN c.edits THEN 4 ELSE 0 END)
                    & ~COALESCE(t.mask, 0)
           END AS mask
    FROM sources s
    JOIN wanted w ON w.tenant_id = s.tenant_id
    LEFT JOIN administrator a ON a.tenant_id = s.tenant_id AND a.set_id = s.set_id
    LEFT JOIN set_covers c ON c.tenant_id = s.tenant_id AND c.set_id = s.set_id
        AND c.object = w.object
    LEFT JOIN taken t ON t.tenant_id = s.tenant_id AND t.group_id = s.group_id
        AND t.object = w.object
    LEFT JOIN grants o ON o.tenant_id = s.tenant_id AND o.set_id = s.set_id
        AND o.kind = 'object' AND o.path = w.resource
    LEFT JOIN grants price ON price.tenant_id = s.tenant_id AND price.set_id = s.set_id
        AND price.kind = 'field' AND price.path = w.resource || '.priceCents'
    LEFT JOIN muted mp ON mp.tenant_id = s.tenant_id AND mp.group_id = s.group_id
        AND mp.kind = 'field' AND mp.path = w.resource || '.priceCents'
    LEFT JOIN muted mo ON mo.tenant_id = s.tenant_id AND mo.group_id = s.group_id
        AND mo.kind = 'object' AND mo.path = w.resource
    LEFT JOIN muted mf ON mf.tenant_id = s.tenant_id AND mf.group_id = s.group_id
        AND mf.kind = 'field' AND mf.path = w.path
), given AS (
    SELECT tenant_id, user_id, object, name, bit_or(mask) AS mask
    FROM per_set
    GROUP BY 1, 2, 3, 4
), compared AS (
    SELECT g.tenant_id, g.user_id, g.object, g.name,
           -- Due: what adding the sets amounts to today.
           CASE WHEN g.name = 'costCents' THEN
                    CASE WHEN (COALESCE(o.mask, 0) & 4) = 4
                         THEN COALESCE(price.mask, 0) & 5 ELSE 0 END
                ELSE CASE WHEN c.reads THEN 1 ELSE 0 END + CASE WHEN c.edits THEN 4 ELSE 0 END
           END AS due,
           -- Had or coming: by the rule, or granted to them since.
           g.mask | COALESCE(held.mask, 0) AS had
    FROM given g
    JOIN wanted w ON w.tenant_id = g.tenant_id AND w.object = g.object AND w.name = g.name
    LEFT JOIN covers c ON c.tenant_id = g.tenant_id AND c.user_id = g.user_id
        AND c.object = g.object
    LEFT JOIN effective o ON o.tenant_id = g.tenant_id AND o.user_id = g.user_id
        AND o.kind = 'object' AND o.path = w.resource
    LEFT JOIN effective price ON price.tenant_id = g.tenant_id AND price.user_id = g.user_id
        AND price.kind = 'field' AND price.path = w.resource || '.priceCents'
    LEFT JOIN effective held ON held.tenant_id = g.tenant_id AND held.user_id = g.user_id
        AND held.kind = 'field' AND held.path = w.path
), lacking AS (
    SELECT tenant_id, user_id, object, name,
           CASE WHEN (due & 5) <> 0 AND (had & 5) = 0 THEN 1 ELSE 0 END
         + CASE WHEN (due & 4) <> 0 AND (had & 4) = 0 THEN 4 ELSE 0 END AS mask
    FROM compared
)
SELECT t.slug::text AS tenant, u.email::text AS person, l.object::text AS object,
       string_agg(l.name || CASE l.mask WHEN 1 THEN ' (read)' WHEN 4 THEN ' (edit)'
                                        ELSE ' (read, edit)' END,
                  ', ' ORDER BY l.name COLLATE "C") AS misses
FROM lacking l
JOIN tenants t ON t.id = l.tenant_id
JOIN users u ON u.id = l.user_id AND u.tenant_id = l.tenant_id
WHERE l.mask <> 0
GROUP BY t.slug, u.email, l.object
ORDER BY tenant, person, object;
