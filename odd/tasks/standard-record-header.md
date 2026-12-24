# Standard record: header, status path, list order and search key

First slice of the standard record approved by the user (mockups in `design/standard-record/`, from branch `audit/sellium-arconte`).
Worktree `/private/tmp/vantegrate-arconte-fixes`, branch `feat/standard-record-header` on top of `fix/arconte-void`.

## Specs
Header («Y que se muestra digamos en la cabecera del registro tipo aparece esto: ARC-000023 y que mas?»)
- S1 Every record page has the same header, one shared component used by the records of any object and by the Arconte documents: icon, type of record, name, actions on the right, then up to five key fields, then the status path. «esto es estandar entonces todos los registros de un objeto deberian tener esto, al menos que tengan algo custom, asi como hay en SF».
- S2 Icon: two-tone family of Setup (`design/standard-record/record.mjs`, `rec`): navy strokes and one gold part, no tile. Order, product, customer, document; one neutral record icon in the same family for any other object. Tokens only.
- S3 Key fields, label over value: Order: Cliente (link), Total, Productos, Fecha. Product: Precio, Stock, Stock mínimo, SKU, Categoría (link). Customer: Correo, Teléfono and the next useful fields. Arconte document: Proveedor, Comprobante («Factura A 0004-00001288»), Total (a credit note negative), Emisión, Confianza. Any other object: its first five useful fields, with the rule the default list columns already use (no identifiers, long texts, notes, status nor the name).
- S4 A key field the person cannot read is left out (documents: «Sin acceso», as in the rest of that screen). An empty one shows «—». Values use the same formats as the detail. The header follows inline edits without reloading.
- S5 The key fields live in one typed description of the layout of a record, with the standard as default and one entry per object that differs. No screen to change it and no per-client layouts yet.
Status path («el status path siento que esta muy pegado arriba no?»)
- S6 The path has its own band: a line above and 12 px of air above and below (16 px of side padding on the phone, 20 on the computer), never touching the title. Arrow segments as in the mockup, done steps with a check, the current one in navy. On the phone: the name of the current step and thin segments.
- S7 Cancelled or voided is not one more step: it replaces the path by a single red segment. The rest of today's behavior is kept: choosing a step, confirming, Escape, keyboard, permissions, orders changed only by their actions, accessible names.
Order («el asc y desc no funciona muy bien con todos»)
- S8 Reproduced: the total of the Arconte inbox is ordered as text (50000 between 401210 and 501210). It is ordered as a number, with the sign it is shown with (a credit note is negative). Check every other numeric and date column for the same mistake.
- S9 Reproduced: status is ordered by its internal English word. It follows the life of the document (processing, review, validated, approved, exported, error, voided). Picklist columns of records follow the order of their options.
- S10 Reproduced: reference columns (Categoría, Cliente) are ordered by internal id. They are ordered by the name shown. A name the person may not read is never revealed by the order.
- S11 Text is ordered as in Spanish: no difference by capitals or accents. Empty values go last in both directions. The order is stable across pages, with no repeated nor skipped rows. First click ascending, second descending, third none, on every sortable header.
Search key («el atajo de / no funciona»)
- S12 Reproduced: «/» does nothing after ticking a row or using a drop-down, nor in screens without a list. It moves to the search of the list from anywhere except where the person writes (text fields, text areas, editable content); ticking boxes, drop-downs and buttons are not writing. In screens without a list search it opens the general search. It works with keyboards where «/» needs Shift. One shared rule, not a copy per screen.

## Tasks
- [x] T1 (S8-S11) Order, backend and web. Risk: item 3 (shared record list). Commit:
- [x] T2 (S12) Search key. Risk: item 3. Commit:
- [x] T3 (S1-S7) Header and path. Risk: item 3 (shared record page). Commit:
- [x] T4 Independent verification, contracts, demo.

## Log
- L1 (user, verbatim) «Y que se muestra digamos en la cabecera del registro tipo aparece esto: ARC-000023 y que mas? ademas el status path siento que esta muy pegado arriba no? el asc y desc no funciona muy bien con todos, eso tambien quiero que te fijes. Hay que acordarse que esto es estandar entonces todos los registros de un objeto deberian tener esto, al menos que tengan algo custom, asi como hay en SF, pero en si esto deberia ser el estandar al menos que se quiera cambiar la distribuciones de tales. Se podria hacer eso igual tener varias formas de distribuir el documento. Por cierto, el atajo de / no funciona»
- L2 Several ways to lay out a record are a possibility the user named, not a request yet; where to choose it is Setup, which waits.
- L3 `feat/frontend-practices` does not touch `EntityDetailHeader` nor `StatusPath`; it touches `EntityDetailLayout` and `GlobalSearch` («/» inside Setup): keep those edits minimal.
- L4 Walk in the browser: the header, the band of the path and the order work; with a search active no column was ordered (the server refused fields without an index when paging by cursor). On this branch the general search is a placeholder without a text field («La búsqueda de registros aún no está disponible»), so in screens without a list «/» opens it like ⌘K but there is nothing to type in; `feat/frontend-practices` brings the field («Buscar pantalla») and owns that file. S12 is complete only after that merge.
- L5 (user, verbatim) «Okey me gusta, se ve linda, entonces asi se ven los demas objetos verdad? aunque ahora realmente esto es solo arconte no? Ahora vamos por sellium? Y como quedo lo del setup para poder configurar Arconte?»
- L6 Independent verification: S7 failed (terminal states could not be chosen nor left in an editable path) plus three small ones; all fixed. Ordering 20,000 orders by the name of 20,000 customers: 23-49 ms per request. Contracts records 237 and core 566, web 4009 passed. The order total shows no currency until the branch with the currency per line is merged.
