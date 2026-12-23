exec(open("/tmp/apps-audit/seed.py").read().split("def rec(")[0])
B="/api/v1/objects/"
print("cliente repetido",call("POST",B+"Customer/records",{"data":{"Name":"Lucía G.","email":" LUCIA@example.com "}},T)[0])
r=call("POST",B+"Product/records",{"data":{"Name":"Otro taladro","priceCents":100,"sku":" brv-001 ","currency":"ARS"}},T);print("sku repetido",r[0],str(r[1])[:330])
r=call("POST",B+"Customer/records",{"data":{"Name":"Mal","email":"no-es-mail"}},T);print("correo invalido",r[0],str(r[1])[:260])
