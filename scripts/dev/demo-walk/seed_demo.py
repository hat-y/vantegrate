exec(open("/tmp/apps-audit/seed.py").read().split("def rec(")[0])
def cuit(b):
    w=[5,4,3,2,7,6,5,4,3,2];r=11-sum(int(x)*y for x,y in zip(b,w))%11;r={11:0,10:9}.get(r,r);return f"{b[:2]}-{b[2:]}-{r}"
N,PL,TS,LT,SG,BR=[cuit(x) for x in ("3071234561","3070555123","3069877001","3071600450","3068123400","3070998877")]
sql("delete from arconte_documents")
D=[("exported","upload","Distribuidora Norte S.A.",N,"Factura","0004","00001251",414223.55,86986.95,0,501210.50,22),
("approved","whatsapp","Papelera del Litoral",PL,"NotaCredito","0012","00000099",41322.31,8677.69,0,50000,7),
("approved","upload","Papelera del Litoral",PL,"Factura","0012","00000430",165289.26,34710.74,0,200000,8),
("validated","upload","Transporte Sur S.R.L.",TS,"Factura","0003","00000077",248934.30,52276.20,0,301210.50,6),
("processing","upload",None,None,None,None,None,None,None,None,None,0),
("review","whatsapp","Servicios Generales Rosario S.A.",SG,"Factura","0007","00000310",331578.93,69631.57,0,401210.50,3),
("review","email","Distribuidora Norte S.A.",N,"Factura","0004","00001288",262500,51125,11875,325500,4),
("review","email","Distribuidora Norte S.A.",N,"Factura","0004","00001251",414223.55,86986.95,0,501210.50,1)]
q=lambda v:"null" if v is None else ("'"+v+"'" if isinstance(v,str) else str(v))
ids={}
for st,src,s,c,ty,pv,num,net,vat,per,tot,age in D:
    i=sql(f"""insert into arconte_documents (id,tenant_id,status,source,supplier_name,supplier_tax_id,buyer_name,buyer_tax_id,document_type,letter,point_of_sale,document_number,issue_date,due_date,currency,payment_terms,net_amount,non_taxed_amount,vat_amount,perceptions_amount,total_amount,cae,cae_due_date,validation,alert_count,human_touched,confidence,created_at,updated_at)
 select gen_random_uuid(),id,'{st}','{src}',{q(s)},{q(c)},{q('Bravik S.R.L.' if s else None)},{q(BR if s else None)},{q(ty)},{q('A' if s else None)},{q(pv)},{q(num)},{'current_date-'+str(age) if s else 'null'},{'current_date+'+str(30-age) if s else 'null'},{q('ARS' if s else None)},{q('Cuenta corriente 30 días' if s else None)},{q(net)},{0 if s else 'null'},{q(vat)},{q(per)},{q(tot)},{q('70123456789012' if s else None)},{'current_date+6' if s else 'null'},'[]',0,false,{94 if s else 'null'},now()-make_interval(hours=>{2 if not s else age*20+3}),now()-interval '2 hours' from tenants where slug='bravik' returning id""").split()[0]
    ids[(num or "stuck")+("-bis" if num and num in ids else "")]=i
    L=[("CASCO-06","CASCO SEG. C/ARNES",15,11900,178500),("GUA-05","GUANTE NITRILO REF.",40,2100,84000)] if num=="00001288" else [("001","Según detalle",1,net,net)] if s else []
    for k,(co,de,qt,up,am) in enumerate(L,1):
        sql(f"insert into arconte_document_lines (id,tenant_id,document_id,line_number,code,description,quantity,unit,unit_price,vat_rate,amount) select gen_random_uuid(),tenant_id,id,{k},'{co}','{de}',{qt},'un',{up},21,{am} from arconte_documents where id='{i}'")
sql(f"update arconte_documents set currency=null where id='{ids['00000310']}'")
def edit(k,terms):
    r=call("PATCH","/api/v1/arconte/documents/"+ids[k],{"paymentTerms":terms},T)
    print(k,r[0],[(c["code"],c["severity"]) for c in (r[1].get("document") or r[1])["validation"] if c["severity"]!="OK"] if r[0]==200 else r[1])
edit("00001251-bis","30 días")
sql(f"update arconte_documents set unique_key=(select unique_key from arconte_documents where id='{ids['00001251-bis']}') where id='{ids['00001251']}'")
for k in ("00001251-bis","00001288","00000310","00000077"): edit(k,"Contado")
sql(f"update arconte_documents set updated_at=now()-interval '2 hours' where id='{ids['stuck']}'")
json.dump(ids,open("/tmp/apps-audit/ids.json","w")); print(ids)
