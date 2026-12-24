import json, random, subprocess, urllib.request, urllib.error

random.seed(4)
API = "http://127.0.0.1:4148"
DB = open("/tmp/apps-audit/db").read().strip()


def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Host", "bravik.localhost")
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:400]


def sql(text):
    out = subprocess.run(["docker", "exec", "-i", "vantegrate-postgres-1", "psql", "-U", "postgres", "-d", DB, "-At", "-v", "ON_ERROR_STOP=1"], input=text, text=True, capture_output=True)
    if out.returncode:
        print("SQL", out.stderr[:500])
    return out.stdout.strip()


_, me = call("POST", "/api/v1/auth/login", {"email": "admin@bravik.example.test", "password": "E2e-Seed-Pass-1!"})
T = me["accessToken"]
print(("" and "select o.api_name||': '||string_agg(f.api_name||'('||f.label||','||f.kind||case when f.required then '*' else '' end||')', ', ' order by f.sort_order) from object_definitions o join field_definitions f on f.object_id=o.id join tenants t on t.id=o.tenant_id where t.slug='bravik' group by 1 order by 1"))


def rec(obj, data):
    st, r = call("POST", f"/api/v1/objects/{obj}/records", {"data": data}, T)
    if st != 201:
        print(obj, st, str(r)[:300])
        return None
    return r["id"]


people = [("Ferretería El Tornillo", "compras@eltornillo.example"), ("María Fernández", "maria.fernandez@example.com"), ("Construcciones Rosario S.R.L.", "obras@construccionesrosario.example"), ("Juan Pérez", None), ("Distribuidora Litoral de Insumos y Herramientas S.A.", "administracion@litoral.example"), ("Lucía Gómez", "lucia@example.com"), ("Taller Los Hermanos", None), ("Pinturería Color Vivo", "ventas@colorvivo.example")]
customers = [rec("Customer", {k: v for k, v in {"Name": n, "email": e, "phone": f"+54 341 5{random.randint(100000, 999999)}"}.items() if v}) for n, e in people]
cats = [rec("Category", {"Name": n, "slug": n.lower().replace(" ", "-").replace("é", "e").replace("í", "i")}) for n in ["Herramientas eléctricas", "Pinturas", "Bulonería", "Seguridad industrial"]]
prods = []
for i, (n, price) in enumerate([("Taladro percutor 750 W", 18999900), ("Amoladora angular 115 mm", 12450000), ("Látex interior blanco 20 L", 8999000), ("Tornillos autoperforantes x 500", 1299050), ("Guantes de nitrilo reforzados", 459900), ("Casco de seguridad con arnés", 1875000), ("Lijadora orbital", 9990000)]):
    prods.append(rec("Product", {"Name": n, "priceCents": price, "familyId": cats[i % 4], "sku": f"BRV-{i + 1:03d}", "currency": "ARS", "stock": 5 * i, "minStock": 6}))
print("customers", len([c for c in customers if c]), "cats", len([c for c in cats if c]), "products", len([p for p in prods if p]))


ok = 0
for i in range(5):
    if not (customers[i] and prods[i]):
        continue
    st, r = call("POST", "/api/v1/objects/Order/records", {"data": {"Name": f"Pedido {i + 1}", "customerId": customers[i]}, "items": [{"productId": prods[i], "qty": i + 1}]}, T)
    if st == 201:
        ok += 1
    elif i == 0:
        print("order", st, str(r)[:400])
print("orders", ok)
