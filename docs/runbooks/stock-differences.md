# Diferencias de stock antes de publicar la migración `0089`

Desde `0089` hay un solo número de stock: el del libro de movimientos (`product_stock`). Los productos cuyo registro dice otro número pasan a mostrar el del libro, que es con el que el sistema venía vendiendo, y cada cambio deja una fila en `setup_audit_trail` (`action = stock_mirror`, con el número de antes y el de después).

Antes de publicar, listarlos (solo lee) para que el dueño los revise:

```bash
$C exec -T postgres psql -U postgres -d vantegrate -X -v ON_ERROR_STOP=1 \
  -c 'SET default_transaction_read_only = on' -f - < scripts/ops/stock-differences.sql
```

`$C` es el `docker compose` del entorno (ver `cutover-bravik.md`). Hace falta un rol que saltee RLS (`postgres`): con otro la consulta responde vacía aunque haya diferencias.

Si un número del registro es el correcto, después de publicar se carga con «Ajustar stock» («Conté y hay otra cantidad»). Para ver lo que la migración cambió:

```sql
SELECT t.slug, a.target_key AS product, a.before ->> 'stock' AS record_said, a.after ->> 'stock' AS ledger
FROM setup_audit_trail a JOIN tenants t ON t.id = a.tenant_id
WHERE a.action = 'stock_mirror' ORDER BY t.slug;
```
