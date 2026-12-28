# Any Excel: columns, products without a code, sheets, categories

Follows `odd/tasks/sellium-loads.md`; its S1-S8 and R1-R8 still hold. Branch `feat/sellium-columns` from `main` 9d105986.
Two deliveries: T1-T2, then T3-T4. Nothing is pushed or deployed without the owner's word.

## Specs
- S1 «Avisar qué columnas no se van a cargar, y ofrecerte elegir a dónde va cada una: «"Ref. interna", ¿es el SKU?».» In the chat, the card and the answer say every column left out; the person can say which field it is.
- S2 «Avisar si los productos no tienen SKU, y ofrecer buscarlos por nombre para no duplicar.» In the chat and in the screen.
- S3 «Elegir la hoja y separar clientes de productos, con una tarjeta para cada uno.» And: it stops and asks when the file does not look like what was asked, before any card.
- S4 «Cargar categorías solas», in the screen and in the chat, with the same permissions, review and undo.
- S5 For S1 the model is told the titles of the columns it did not recognise («Hoy no los ve; no son las filas, pero es un poco más de información que sale del archivo», accepted by the owner, L2). Rows without problems never.

## Tasks
- [x] T1 (S1, S5) columns. Route: worker. afba0113, 278cede8, 2986a5dd.
- [x] T2 (S2) products without a code. Route: the same worker, after T1. afba0113, 885c8b0a, 278cede8.
- [ ] T3 (S3) sheets, and asking when it does not match. Route: worker, second delivery.
- [ ] T4 (S4) categories alone. Route: worker, second delivery.
- [ ] T5 independent verification and a talk with the real model, per delivery.

## Design of T1
- For each sheet and kind, when the row of titles has at least two distinct fields recognised and no cell that looks like data (`@`, or a number first once the currency is taken away), the model is also told the titles nobody took: clipped to 60 characters, at most 30, without invisible characters, inside the fence of untrusted text. Otherwise only how many columns are left out, and the card lists them (L4). With nothing recognised no text of the sheet is told (a sheet without titles would give its first row): F1 and L6 of the earlier file stay closed.
- `sellium.import` takes `columns`: a list of `{ title, field }`, `field` empty to leave the column out. The title is one of the sheet, compared normalised; one that is not there, or that two columns share, is refused by name and nothing changes. It works on the live draft like `corrections` (R2, R8), with the function of the screen for the mapping: a field goes to one column, the previous one is left out and that is said.
- After a change of columns, the rows open to the chat (R1) are those with a problem in the file as it came WITH the new columns. A correction on a row that is no longer open is dropped and said: otherwise a wrong column could open a good row, change it and close it again.
- The card always says «Columnas que no se cargan» with their titles, and each column the person assigned («Ref. interna → SKU»). They are part of what is approved (R4 already compares the columns).
- The description of the tool: say which columns are left out; ask what they are when they could be a field of the system; assign only what the person says or accepts. When the system has no such field, say that the data is not loaded and that a field can be created in Configuración.

## Design of T2
- What finds an existing record today does not change by itself. New choice of a load, `match_by_name` (off unless the person chooses it), only for products and only for rows without a code: the existing product with the same name, compared normalised, is the one of that row. Two existing ones with that name, or two rows of the file with it, are a problem of the row that says so; nothing is guessed. Same visibility and permissions as the look-up by code.
- The screen offers it where it asks what to do with the existing ones, only when some product row has no code or no column is the code. The chat takes it as `match_by_name`.
- The card and the review say how many products come without a code, and that bringing the same file again would create them twice unless they are looked for by name. For customers without identification nor e-mail, only the notice.
- 10.000 rows stay within seconds: one set look-up, not one per row.

## Log
- L1 Owner, 2026-12-27, verbatim: «Por cierto como sabe que son productos lo que carga? Esto te hablo del modelo, mira si le pasaba un excel de clientes o de categorias? o de ambas? podria hacerlo?» and «Y si el excel tiene todo junto es capaz de separarlo? En caso de que no tenga no se SKU o algo dque n o tengamos nostoros pero si ellos, es capaz de entenderlo?»
- L2 Proposed the four points of S1-S4 in that order, saying that S1 shows the model the titles it does not recognise; asked «¿Hago las cuatro, o empiezo por la 1 y la 2?», verbatim: «Dale». Taken as the four, in order, in two deliveries.
- L3 The Mac restarted and cut the writer; its work was kept in 43fffa11. Owner, 2026-12-27, verbatim: «Se reinició la Mac y se cortó el subagente. Su trabajo quedó a medias en el commit provisorio 43fffa11, en .claude/worktrees/sellium-loads, sin verificar. Revisá qué falta de T1 y T2 antes de seguir. No corras compilaciones ni suites en paralelo.»
- L4 One recognised field did not prove a row of titles: «unidad», «Empresa» or «Producto» in a sheet without titles made a row of data the titles, and its cells (name, CUIT, e-mail) would have been told. Found by reading, before any delivery; hence the rule of two fields and no data. Accepted residue: a row of data with two words equal to names of fields and no cell that starts with a number or has `@`. Cost: with one recognised title the model cannot name the others; the person reads them in the card and says which is which.
- L5 A load whose sheet or titles were moved on the screen stays closed to the chat also after `columns` or `match_by_name`.
- L6 The title of a field the person may not write («Costo») is told as not loaded, never its cells; assigning to it is refused like a field that does not exist.
- L7 Native review of afba0113 and 885c8b0a: approved, four warnings, all fixed after it. Two rules changed: a row good in the file that a later change of the chat (columns, or looking up by name) makes wrong is told by number and reason, never what it says; and names equal only without the ñ («Caña», «Cana») are a problem of the row, not the same product.
- L8 2986a5dd with `main` 7ce59488 merged, one step at a time: fmt, clippy, typeshare, typecheck and lint clean; unit 909; contracts core 683, vantios_a 118, vantios_b 287, vantios_c 99; web 5.638 (1 skipped). The review of 10.000 rows by name takes 1,1 s. Shards records and chat left to CI. Read three times by an independent verifier, without running; 2986a5dd itself, which closes what the third reading found, was not read again. Pending: the talk with the real model (the key of OpenRouter is not in the session).
- L9 Asked how to try it with the real model and whether to open the PR, the owner chose first the talk, then, 2026-12-27: «Abrir el PR sin esa prueba» (the branch goes up and the PR is opened, neither merged nor deployed; he tries the real model in Bravik). T5 of this delivery keeps only its verification.
