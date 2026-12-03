# Filtros: OR / grupos / owner (fase 2)

## Estado (2026-08-06)

**Front:** la UI de lógica (Y / O / Personalizada) es **siempre** parte del
panel cuando hay 2+ condiciones. Escribe `?filterLogic=` cuando corresponde.

**Backend:** aún puede ignorar `filterLogic` si `FEATURE_FILTER_TREE_ENABLED`
está **off** (kill-switch de ops; default off en bravik-back hoy). Las hojas
`filter[campo]=…` siguen funcionando igual.

| Capa | Estado |
|---|---|
| `filterLogic=AND(1,OR(2,3))` lisp-like, depth≤2 | ✅ back |
| Storage dual-read (array plano + tree) | ✅ back |
| Pipeline query → árbol + validación de IDs | ✅ back |
| SQL con paréntesis | ✅ back |
| Route: árbol solo si flag on **y** `filterLogic` presente | ✅ back |
| View preferences: lee legacy/tree, serializa árbol | ✅ back |
| UI Filter Logic (Y / O / personalizada) | ✅ front (siempre con 2+ condiciones) |
| Filter by Owner | ❌ auth + ownership (pendiente) |

Con el kill-switch del back **off**: el front igual muestra lógica y puede
escribir `filterLogic`; el back lo **ignora** y aplica AND de las hojas.

Con el kill-switch del back **on**:

- Front escribe `?filterLogic=` + hojas en orden estable
- Panel muestra Y / O / Personalizada (lisp) con 2+ condiciones
- Views se guardan como árbol

## Contrato de wire (confirmado)

- **Hojas:** field-keyed — `filter[campo]=valor` (eq implícito) o
  `filter[campo__op]=valor`. No reemplazar por `filter[id]`.
- **Números en la lógica:** ordinal 1..n de esas hojas en orden de parseo.
- **Lógica:** lisp-like, p. ej. `AND(1,OR(2,3))`. Depth máxima = 2.
- **Sin `filterLogic`:** AND de todas las hojas (= legacy).
- **Views JSON:** lectura dual (array plano o árbol); escritura: array
  plano cuando la lógica es AND implícito (compatible con backs legacy);
  árbol solo con OR / personalizada.

## Front (archivos)

- `src/custom/lib/filterLogic.ts` — parse/serialize, tree materialize
- `useListViewState` — `filterLogic` en estado + `setFilters(clauses, logic?)`
- `FilterPanel` / `FilterPanelTrigger` — UI de lógica
- `useViewPreferences` — `toViewFilterTree` al guardar
- `listRecords` / `EntityList` — pasan `filterLogic` al back

## Filter by Owner (sigue bloqueado)

Pre-filtro aparte (`owner=me|all`). Requiere user id estable, `ownerId` en
registros, contrato de lista, UI compacta junto al panel.

## Wire legacy que no hay que romper

- `eq` implícito → `filter[campo]=valor` (nunca `__eq`)
- `like` → front manda `%valor%`
- `null` → `true` / `false`
- Views PATCH: operadores bare; `in`/`between` arrays; no campo `q`
