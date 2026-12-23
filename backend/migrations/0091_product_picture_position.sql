-- Main picture of a product (sellium-records S14): the first one by position. Choosing another one
-- moves the ones ahead of it after the last, so the app role may write that column too. RLS and
-- UNIQUE (tenant_id, product_id, position) of 0031 keep applying.
GRANT UPDATE (position) ON product_media TO vantegrate_app;
