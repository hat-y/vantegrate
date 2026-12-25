# Sellium and Excel: bring in and export products, customers and orders
Branch `feat/sellium-excel` from `main` 73eb7d4a, worktree /private/tmp/vantegrate-excel. Design: `design/listas-excel/`; chosen: `02-dentro-de-nuevo.html` (B), with `03`, `04`, `05` and `06-si-algo-falla.html`. Nothing is pushed or deployed without the owner's word.

## Specs
- S1 Export of Producto, Cliente and Pedido from the list, in Excel (`.xlsx`) and CSV: every record of the list with its filters, search, order and visible columns, not only the page. 5.000 records are exported whole. Only what the person may see: sharing, object and field permissions as in the list. Money and dates are real numbers and dates in Excel; a text that starts like a formula never runs as one, in both formats.
- S2 Bringing in products and customers from `.xlsx`, `.xls` or `.csv` «si vienen empresas que ya tienen su propio Excel»: any layout, the columns are recognised and can be corrected, Argentine and English numbers and dates, CSV with comma, semicolon or tab, UTF-8 or Windows-1252. Orders are only exported for now (proposed to the owner, who did not object).
- S3 Nothing is saved before the review, which says how many are new, how many are updated, and each row with a problem: row number, column, value and how to fix it. An existing product is found by its code (SKU); an existing customer by identification, else email. The person chooses to update the existing ones or to leave them. An empty cell never erases a stored value.
- S4 «si es que algo falla […] se le podria decir al usuario»: every failure says what happened, where and what to do next, in plain Spanish, and whether something was saved. The save is all or nothing: a cut in the middle saves nothing and the file and corrections are still there. The rows with problems can be corrected there, downloaded in a file with a column «Qué corregir», or left out. The export fails out loud and never leaves an incomplete file.
- S5 A finished load can be undone whole: what it created goes to the bin, what it updated returns to what it was, except a record changed later, which is left alone and reported. Repeating a confirmation (double click, retry) never loads twice.
- S6 Permissions as grants (AGENTS.md rule 7): `tool.sellium-export:execute` and `tool.sellium-import:execute`, each together with the permission of the object (read; create and update) and of each field. Same validations as the form (unique SKU, statuses, categories, stock only through the ledger). Provision and seed give them to the system administrator.
- S7 In the list: «Exportar» with its menu, and «Nuevo» with «Un producto» and «Muchos, desde un Excel o CSV»; without the import grant «Nuevo» stays a plain button. On a phone, in the «···» menu.
- S8 «son distintos al que tiene mesa de entrada»: the lists of Sellium look like the Mesa de entrada: states as buttons with their counts, code under the name, always «$» for pesos, «Sin stock» and low stock marked.

## Tasks
- [x] T1 (S1, S6) export, backend. Route: worker.
- [x] T2 (S2-S6) import: read, recognise, review, save, undo; backend. Route: worker.
- [ ] T3 (S1-S5, S7) export and import in the web. Route: worker, after T1 and T2.
- [ ] T4 (S8) look of the lists. Route: worker, after T3.

## Log
- L1 Owner, verbatim: «Eso estaría bastante bueno, porque si vienen empresas que ya tienen su propio Excel, pueden exportar en Excel o en CSV o en lo que sea. […] Creo que dejarlo a la vista. […] O cuando pongan un nuevo pedido, que sea o exportar en CSV o exportar en Excel. […] También me di cuenta de una cosa, es que en el "practi Customer" y todos estos son distintos al que tiene mesa de entrada, que es la parte de Arconte.»
- L2 Owner, choosing on the mockup, verbatim: «Para mi el B, y por cierto si es que algo falla digamos esto se le podria decir al usuario como para importar digo, para exportar supongo que lo haria bien»
- L3 T1 and T2 done by a worker (commits "feat(sellium): export…" and "feat(sellium): import…"). Migrations 0103 and 0104. Endpoints: `GET /objects/{Product|Customer|Order}/records/export?format&columns&<list params>`; under `/sellium/imports`: `POST` multipart `object,file`; `GET /{id}`; `PATCH /{id}` `{sheet,headerRow,mapping,onExisting}`; `GET /{id}/review?page,pageSize,filter`; `PATCH /{id}/rows/{row}` `{values,leftOut}`; `GET /{id}/problems?format`; `POST /{id}/confirm` `{expectedNew,expectedUpdate,createCategories,leaveOutProblems}`; `POST /{id}/undo`. 5.000 products on this Mac: review 0,03 s, create 11 s, undo 10-11 s; with the machine loaded 48-80 s; one production CPU not tried.
- L4 For T3: `featureCatalog.ts` needs both grants; the page keeps the load id in its address (there is no list endpoint); the proxy has to allow 10 MB uploads and saves of up to 180 s.
