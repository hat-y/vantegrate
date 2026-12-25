# A custom object «Vehículo» with its tab in Sellium, to walk its windows. Idempotent enough for a demo.
exec(open("/tmp/apps-audit/seed3.py").read().split("_, me = call")[0])
_, me = call("POST", "/api/v1/auth/login", {"email": "admin@bravik.example.test", "password": "E2e-Seed-Pass-1!"})
T = me["accessToken"]
ADMIN = "/api/v1/admin/custom-objects"
status, made = call("POST", ADMIN + "/objects", {"apiName": "Vehiculo", "label": "Vehículo", "pluralLabel": "Vehículos"}, T)
print("object", status)
if status == 201:
    access = [{"permissionSetKey": "system_administrator", "read": True, "edit": True}]
    for name, label, kind, required in [("patente", "Patente", "text", True), ("km", "Kilómetros", "number", True), ("alta", "Fecha de alta", "date", False), ("observaciones", "Observaciones", "text", False)]:
        print(name, call("POST", f"{ADMIN}/objects/{made['id']}/fields", {"apiName": name, "label": label, "kind": kind, "config": {}, "required": required, "fieldAccess": access}, T)[0])
    print("tab", call("POST", "/api/v1/admin/navigation/apps/sellium/tabs", {"slug": "vehiculos", "label": "Vehículos", "objectApiName": "Vehiculo__c"}, T))
    print(call("POST", "/api/v1/objects/Vehiculo__c/records", {"data": {"Name": "Camioneta", "patente": "AB123CD", "km": 120}}, T)[0])
