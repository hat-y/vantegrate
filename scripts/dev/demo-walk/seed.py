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

lines = []
sql("delete from console_messages; delete from console_conversations; delete from arconte_documents;")
chats = [("Whatsapp", "María Fernández", ["Hola, ¿tienen taladros en stock?", "Hola María. Sí, tenemos el percutor de 750 W a $ 189.999.", "¿Hacen envíos a Funes?"], False, True, False),
         ("Instagram", "Taller Los Hermanos", ["Buenas, necesito presupuesto por 10 cascos", "¡Hola! Te paso el presupuesto en un momento."], True, False, False),
         ("Whatsapp", "Construcciones Rosario S.R.L.", ["Les mando la factura del pedido anterior", "Recibida, gracias. Queda en revisión."], False, False, False),
         ("Web", "Visitante de la web", ["¿Cuál es el horario de atención?", "Atendemos de lunes a viernes de 8 a 18 h."], False, False, True),
         ("Email", "administracion@litoral.example", ["Adjunto la orden de compra 0045 para su confirmación. Quedo atenta a la fecha estimada de entrega y a la forma de pago. Saludos cordiales, Administración."], False, True, False),
         ("Whatsapp", "Juan Pérez", ["Gracias, quedó perfecto"], False, False, True)]
for i, (ch, name, msgs, hitl, needs, closed) in enumerate(chats):
    lines.append(f"""with c as (insert into console_conversations (id, tenant_id, channel, session_key, display_name, is_human_in_the_loop, needs_human_intervention, is_closed, closed_at, last_message_date, last_message_preview)
 select gen_random_uuid(), t.id, '{ch}', 'demo-{i}', '{name}', {hitl}, {needs}, {closed}, case when {closed} then now() end, now() - make_interval(mins => {i * 37 + 2}), '{msgs[-1][:90]}' from tenants t where slug='bravik' returning id, tenant_id)
 insert into console_messages (id, tenant_id, conversation_id, text, is_inbound, is_agent_message, source, sent_date)
 select gen_random_uuid(), c.tenant_id, c.id, m.text, m.n % 2 = 1, m.n % 2 = 0, case when m.n % 2 = 1 then 'channel' else 'bot' end, now() - make_interval(mins => {i * 37 + 20} - (m.n * 4)::int)
 from c, (values {', '.join(f"({n + 1}, '{m}')" for n, m in enumerate(msgs))}) as m(n, text);""")
docs = [("approved", "upload", "Distribuidora Norte S.A.", 1, 0, 2), ("review", "whatsapp", "Papelera del Litoral", 2, 2, 1), ("validated", "upload", "Transporte Sur S.R.L.", 3, 0, 4), ("error", "email", "Servicios Generales Rosario y Asociados S.A.", 4, 1, 9), ("exported", "upload", "Distribuidora Norte S.A.", 5, 0, 20), ("review", "email", "Limpieza Total", 6, 1, 0), ("approved", "whatsapp", "Papelera del Litoral", 7, 0, 33)]
print("estados", sql("select pg_get_constraintdef(oid) from pg_constraint where conrelid='arconte_documents'::regclass and contype='c' and pg_get_constraintdef(oid) ~ 'status|source'")[:900])
for st, src, sup, n, alerts, age in docs:
    total = 100000 * n + 1210.5
    lines.append(f"""insert into arconte_documents (id, tenant_id, status, source, supplier_name, document_number, validation, alert_count, human_touched, created_at, document_type, letter, point_of_sale, supplier_tax_id, issue_date, due_date, currency, payment_terms, net_amount, non_taxed_amount, vat_amount, perceptions_amount, total_amount, cae, cae_due_date)
 select gen_random_uuid(), t.id, '{st}', '{src}', '{sup}', '{n:08d}', '[]'::jsonb, {alerts}, false, now() - make_interval(days => {age}), 'Factura', 'A', '0004', '30-7123456{n}-1', current_date - {age + 3}, current_date + {20 - age}, 'ARS', 'Cuenta corriente 30 días', {total / 1.21:.2f}, 0, {total - total / 1.21:.2f}, 0, {total}, '7012345678901{n}', current_date + 8 from tenants t where slug='bravik';""")
for l in lines:
    sql(l)
print("chats", sql("select count(*) from console_conversations"), "docs", sql("select status, count(*) from arconte_documents group by 1").replace("\n", " "))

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
