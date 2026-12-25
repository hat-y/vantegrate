-- Products whose record says one stock and the ledger another (migration 0089 makes the record
-- say the ledger's). Read-only. Run before publishing, with a role that bypasses RLS:
-- docs/runbooks/stock-differences.md.
SELECT t.slug AS tenant,
       r.id AS product,
       r.data ->> 'sku' AS sku,
       r.data ->> 'stock' AS record_stock,
       s.quantity AS ledger_stock,
       r.deleted_at IS NOT NULL AS in_recycle_bin
FROM product_stock s
JOIN custom_object_records r ON r.tenant_id = s.tenant_id AND r.id = s.product_id
JOIN tenants t ON t.id = s.tenant_id
WHERE r.data -> 'stock' IS DISTINCT FROM to_jsonb(s.quantity)
ORDER BY t.slug, sku, r.id;
