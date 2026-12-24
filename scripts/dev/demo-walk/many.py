"""More orders and stock movements for one client and one product, so their lists have pages."""
exec(open("/tmp/apps-audit/seed3.py").read().split("people = [")[0])


def records(obj, name):
    _, r = call("GET", f"/api/v1/objects/{obj}/records?legacy=offset&pageSize=100", None, T)
    return next(x["id"] for x in r["items"] if x["data"]["Name"] == name)


client = records("Customer", "Ferretería El Tornillo")
drill = records("Product", "Taladro percutor 750 W")
glove = records("Product", "Guantes de nitrilo reforzados")
for reason, quantity in [("received", 400), ("lost", 3), ("received", 12), ("count", 350), ("lost", 1)] * 5:
    call("POST", f"/api/v1/sellium/products/{drill}/stock-adjustments", {"reason": reason, "quantity": quantity}, T)
ids = []
for i in range(14):
    st, r = call("POST", "/api/v1/objects/Order/records", {"data": {"Name": f"Pedido {i}", "customerId": client}, "items": [{"productId": drill, "qty": i % 5 + 1}, {"productId": glove, "qty": 14 - i}]}, T)
    if st == 201:
        ids.append(r["id"])
for o in ids[:5]:
    call("POST", f"/api/v1/objects/Order/records/{o}/actions/confirm", None, T)
print("orders", len(ids))
