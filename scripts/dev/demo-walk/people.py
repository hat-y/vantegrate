# People of the demo to try the permissions; same password as the administrator.
import subprocess

DB = open("/tmp/apps-audit/db").read().strip()
SQL = """
SET app.tenant_id = '';
DO $$
DECLARE t uuid; admin users%ROWTYPE; person record; u uuid; depot uuid; reading uuid;
BEGIN
  SELECT id INTO t FROM tenants WHERE slug = 'bravik';
  PERFORM set_config('app.tenant_id', t::text, true);
  SELECT * INTO admin FROM users WHERE tenant_id = t AND email = 'admin@bravik.example.test';
  SELECT id INTO reading FROM permission_sets WHERE tenant_id = t AND label = 'Consulta de Sellium';
  SELECT id INTO depot FROM permission_sets WHERE tenant_id = t AND key = 'deposito_demo';
  IF depot IS NULL THEN
    depot := gen_uuid_v7();
    INSERT INTO permission_sets (id, tenant_id, key, label, description)
      VALUES (depot, t, 'deposito_demo', 'Depósito', 'Ve Sellium y despacha pedidos');
    INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
      SELECT gen_uuid_v7(), t, depot, resource_type, resource_key, actions_mask
      FROM permission_set_grants WHERE permission_set_id = reading;
    INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
      SELECT gen_uuid_v7(), t, depot, 'tool', 'sellium-orders-dispatch', max(actions_mask)
      FROM permission_set_grants WHERE tenant_id = t AND resource_key = 'sellium-orders-dispatch';
  END IF;
  FOR person IN SELECT * FROM (VALUES
      ('vendedor@bravik.example.test', 'Valentina Vendedora', 'Vendedor'),
      ('deposito@bravik.example.test', 'Diego Depósito', 'Depósito'),
      ('consulta@bravik.example.test', 'Clara Consulta', 'Consulta de Sellium')) v (email, name, label)
  LOOP
    SELECT id INTO u FROM users WHERE tenant_id = t AND email = person.email;
    IF u IS NULL THEN
      u := gen_uuid_v7();
      INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active, profile_id, role_id, must_change_password)
        VALUES (u, t, person.email, admin.password_hash, person.name, true, admin.profile_id, NULL, false);
      INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id)
        SELECT gen_uuid_v7(), t, u, id FROM permission_sets WHERE tenant_id = t AND label = person.label;
    END IF;
  END LOOP;
END $$;
SELECT u.display_name || ': ' || string_agg(p.label, ', ') FROM users u
JOIN user_permission_sets a ON a.user_id = u.id JOIN permission_sets p ON p.id = a.permission_set_id
JOIN tenants t ON t.id = u.tenant_id AND t.slug = 'bravik' GROUP BY u.display_name ORDER BY 1;
"""
out = subprocess.run(["docker", "exec", "-i", "vantegrate-postgres-1", "psql", "-U", "postgres", "-d", DB, "-At",
                      "-v", "ON_ERROR_STOP=1"], input=SQL, text=True, capture_output=True)
print(out.stdout[-600:], out.stderr[-600:])
