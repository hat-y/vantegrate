-- What is repeated today, before and after publishing migration 0090: live products that share a
-- SKU (they stay until it is edited) and customers that share an e-mail, phone or identification.
-- Read-only; run with a role that bypasses RLS. It compares as the system does.
SELECT t.slug AS tenant, 'sku' AS repeated, k.value, count(*) AS records,
       string_agg(COALESCE(r.data ->> 'Name', '') || ' [' || r.id || ']', ', ' ORDER BY r.created_at) AS which
FROM custom_object_records r
JOIN object_definitions o ON o.id = r.object_id AND o.tenant_id = r.tenant_id AND o.api_name = 'Product'
JOIN tenants t ON t.id = r.tenant_id
CROSS JOIN LATERAL (SELECT NULLIF(lower(btrim(r.data ->> 'sku')), '') AS value) k
WHERE r.deleted_at IS NULL AND k.value IS NOT NULL
GROUP BY t.slug, k.value
HAVING count(*) > 1
UNION ALL
SELECT t.slug, k.kind, k.value, count(*),
       string_agg(COALESCE(r.data ->> 'Name', '') || ' [' || r.id || ']', ', ' ORDER BY r.created_at)
FROM custom_object_records r
JOIN object_definitions o ON o.id = r.object_id AND o.tenant_id = r.tenant_id AND o.api_name = 'Customer'
JOIN tenants t ON t.id = r.tenant_id
CROSS JOIN LATERAL (VALUES
    ('email', NULLIF(lower(btrim(r.data ->> 'email')), '')),
    ('phone', NULLIF(regexp_replace(
        regexp_replace(r.data ->> 'phone', '[^0-9]', '', 'g'), '^0+$', ''), '')),
    ('identification', NULLIF(regexp_replace(
        lower(regexp_replace(r.data ->> 'identificacion', '[^[:alnum:]]', '', 'g')),
        '^(0+|sn|na)$', ''), ''))
) AS k (kind, value)
WHERE r.deleted_at IS NULL AND k.value IS NOT NULL
GROUP BY t.slug, k.kind, k.value
HAVING count(*) > 1
ORDER BY tenant, repeated, value;
