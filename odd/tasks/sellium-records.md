# Sellium: one stock, the order at a glance and no duplicates

Parts 4, 5 and 6 of the plan in `odd/tasks/sellium-arconte-audit.md` (branch `audit/sellium-arconte`, findings F1-F7), on the standard record.
Worktree `/private/tmp/vantegrate-sellium`, branch `feat/sellium-records` = `feat/standard-record-header` + `feat/frontend-practices` (new Setup, currency per order line). Mockups: `design/standard-record/`.

## Resume here
Paused by the user on 2026-12-23 to go on in another session. He is told in Rioplatense Spanish, without technical words, and wants to see each thing working before anything is published. **Nothing is pushed: push, PR, merge and deploy wait for his explicit word, when everything here is finished.**

State
- One branch holds everything: `feat/sellium-records` (Arconte amounts and voiding, standard header, Sellium, new Setup from `main` 87d6952c). `fix/arconte-amounts`, `fix/arconte-void` and `feat/standard-record-header` are inside it.
- Done and verified: S0-S13. The Log says what was found and decided. T5 (pictures, twins): see its line below.
- The worktree lives in `/private/tmp`, which a restart of the Mac empties: commits are safe in the clone, uncommitted work is not. If it is gone: `git worktree prune && git worktree add ~/projects/vantegrate-sellium feat/sellium-records`.
- Demo, data and browser walks: `scripts/dev/demo-walk/README.md`.

Order of the work, one worker at a time (they share files), each with tests seen failing first and its own commits
1. **T10a (S27), the base.** One description of each object in the server: sections, options, required, defaults, filled by the system, who may read or edit each field. It goes first because the fields, the forms and VantiOS read it. Start: `vantegrate-core-metadata`, `builtin.rs`, `core-types/custom_objects.rs`, `recordLayouts.ts`, `EntityExtension`.
2. **T7 (S16-S18), standard fields**, migration `0091`. Check the number against `main` first (lesson 12). Mind: field permissions are closed by default, so new ones must be granted to whoever has every field today; the cost only to who edits products, and never in the public catalog nor n8n.
3. **T8 (S19-S20), a grant per step of an order** and the two read-only sets, migration `0092`. Model: how 0087, 0088 and 0089 add a grant (sets, muting, system administrator, tenant files, `featureCatalog`, `all_tools`). Doors: `orders.rs`, `orders_n8n.rs`, `vantios/write_tools.rs`.
4. **T6 (S21-S24), tables, related lists and header.** Related lists reuse the engine of the main lists (`list_records`), never sort only the rows shown.
5. **T9 (S25-S26), forms.** Show the user a mockup first (he asked for mockups before building at the start): new order, edit product, new client, laptop and phone, in `design/`. Measure with `mod.cjs`: today 1022 px of form in 504.
6. **T10b (S28), VantiOS** with the new fields, steps and an order with its products. Nothing new is turned on.
7. **T11**, independent verification of S14-S28, the six contract shards, walk of the demo, new demo for the user.
8. **Publishing**, only when he says so. Before: bring `main`; run on production, read only, `scripts/ops/stock-differences.sql` and `scripts/ops/duplicates.sql` and give him both lists; human review of migrations 0087-0092 and grants; a quiet hour for 0090 (it locks the records while it runs); try the reading of real invoices, because its instructions changed. He was offered one PR or two (Arconte with the header first, then Sellium).

After this, not started: the chat console asks for less when idle (P7); orders from n8n without duplicates on a retry and a direct mailbox instead of the relay (P8); choosing the layout of a record in Setup; a record page for custom objects; discounts and VAT in the total of an order. Open question for him: link the lines of an invoice to Sellium products (kept apart by default).

How to work here
- Contracts with `CONTRACT_PORT=4318`, one shard at a time; `CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0`. Another session uses `/private/tmp/vantegrate-frontend`: never write there.
- Known to fail once in a while, untouched here: `webhook::a_body_over_the_limit_is_413`, `email_imap_rust` «hides the size», `chat_test_real_n8n_failures_are_502`.

## Specs
Union
- S0 Both sides keep everything they do: the new Setup and currency per line of `feat/frontend-practices`; the header, order, search key, amounts and voiding of `feat/standard-record-header`. «/» opens «Buscar pantalla» with the cursor in its field in every screen without a list, and in Setup lists it goes to the list. The order header says the currency its lines store.
Stock («Un solo número, que se cambia con «Ajustar stock»», approved)
- S1 Reproduced: a product says 25, an order takes 5, a person sets 100 in the record: the record says 100, the system keeps 20 and refuses an order of 50. There is one number, the ledger (`product_stock`). The record, its header, lists, filters, order of the list, forms, catalog, panel, n8n and VantiOS all show it, always equal.
- S2 In the product record the stock is not a field to type in: it is changed with «Ajustar stock» (button in the header): «Conté y hay otra cantidad» (sets), «Entró mercadería» (adds), «Rotura o pérdida» (takes), quantity, optional note, and the resulting number before saving. Never below zero. A new product still accepts its initial stock.
- S3 Nothing that writes `stock` through the API today breaks: a write of a different number is taken as a count, through the same path, and leaves its movement. It asks for the grant of S5 too, which on publishing everyone who edits products receives.
- S4 The product record shows «Movimientos de stock» in Detalles: what happened (order with its link, adjustment with its reason and note, initial stock), who, when, the change and what was left. Newest first, by pages.
- S5 Adjusting has its own grant, `tool.sellium-stock-adjust:execute`, in the permission-set editor. The migration gives it to the sets that can edit products today and mutes it where that is muted.
- S6 Migration on products whose two numbers differ today: the ledger wins, because it is what the system has been selling with, and an audit row keeps the number the record said. Before publishing, a read-only query lists those products for the user to review. No product changes what it can sell.
Order (approved mockup)
- S7 «Detalles» of an order shows its products at first sight: product with link and SKU, price, quantity, available, subtotal, and the total with its currency. The text «Este registro todavía no tiene datos» does not appear in an order.
- S8 In Borrador: change the quantity, remove a line, add a product, without reloading the page. In any other state the lines are read only and «Agregar producto» does not show.
- S9 If something is short, a notice says which product, how many were asked and how many there are, and «Confirmar» explains why it is off.
- S10 «Cancelar pedido» asks first, in a `Modal` with description, and says whether stock goes back and how many units. A cancelled order is final.
- S11 The list of orders shows number, client, date, products, total with currency and status. The cards of the Panel open the list already filtered: «Pedidos por confirmar» the drafts, «Productos con stock bajo» those products.
Duplicates (approved: «Aviso de clientes duplicados y SKU único»)
- S12 Creating or editing a customer with the e-mail, phone or identification of another live one gives a notice with a link to it; it does not stop. The record of a customer with a twin shows it. A person who may not read the other one learns nothing about it.
- S13 Two live products cannot have the same SKU (ignoring capitals and outer spaces); the message says which product has it. Products already repeated stay as they are until their SKU is edited. The e-mail of a customer must look like one.

Images and twins (user: «para mi tiene mas sentido que permita subir una imagen», «El posible duplicado no deberia aparecer a quien se pareceria?»)
- S14 A product has pictures uploaded from the screen: in its record and in the edit form a person sees them, uploads one or several (button, drop, or camera on the phone), chooses the main one, and removes one after a question. No text box asks for keys or addresses. The server route that stores product pictures already exists. A new product takes its pictures right after it is created, without losing what was typed. The main picture shows in the record header in place of the product icon, and small in the list of products.
- S15 A possible duplicate always says who: customers, «Se parece a Lucía Gómez», with what they share and its value, and a visible link that opens it; the same in the notice after saving. In Arconte, «Posible documento duplicado» names the other document with its supplier, voucher, total and status, and a link that opens it. What the person may not read is not said.

Standard fields («Si agrega los campos», on the table proposed)
- S16 Order: Fecha de entrega (date), Forma de entrega (Retiro, Envío), Dirección de entrega (starts with the client's when it is Envío), Forma de pago (Efectivo, Transferencia, Tarjeta de débito, Tarjeta de crédito, Mercado Pago, Cheque, Cuenta corriente), Estado del pago (Pendiente, Parcial, Pagado; a new one is Pendiente), Origen (WhatsApp, Instagram, Web, Mostrador, Teléfono, Correo, Otro; an order born in a chat takes its channel), Motivo de cancelación (asked in the cancel question: El cliente se arrepintió, Falta de stock, Error de carga, Otro; not typed elsewhere). They do not change totals nor the steps of an order. Entrega and payment can be edited after confirming.
- S17 Client: Tipo (Persona, Empresa), Condición frente al IVA (Consumidor final, Responsable inscripto, Monotributista, Exento), Localidad, Provincia (the 24), Código postal. Product: Costo (money, its currency), Alícuota de IVA (21 %, 10,5 %, 27 %, 0 %), Unidad de medida (Unidad, Kilogramo, Metro, Litro, Caja, Pack), Marca, Código de barras. The cost never leaves in the public catalog, in what n8n reads nor to a person without its field permission.
- S18 The fields exist in every tenant, new and old, once, in sensible sections of the record (Entrega, Pago; Datos fiscales, Dirección; Precio y costo, Presentación) and in the form. A tenant that already had a field with that name keeps its own. Existing records stay valid and empty. Permissions: whoever may read or edit every field of the object today gets the new ones; the cost, only who can edit products.
Permissions («separa para tener todo con los permisos sets como deberia»)
- S19 Each step of an order has its own grant in the permission-set editor: Confirmar pedidos (and Volver a borrador), Despachar pedidos (Enviar, Entregar), Cancelar pedidos. Editing an order no longer allows them. The server asks for them in every door (screen, API, VantiOS, n8n); the buttons show only to who has them. The migration gives the three to the sets that edit orders today and mutes them where editing is muted, so nobody loses anything.
- S20 Every action of a person in Sellium and Arconte is gated by a grant shown in the editor: a test lists the routes that change something and their grant, and fails when a new one has none. Two ready sets, assigned to nobody: «Consulta de Sellium» and «Consulta de Arconte», which only read (without the cost).
Record page («Las tablas como se muestran dentro de un registro no me gusta mucho», «este icono se ve medio chico», «los relacionados y todo eso deberia de mostrar bien todo. Los filtros y los sorts tanto asc como desc deberia de funcionar»)
- S21 Every table inside a record looks like the lists of the platform: its own white card, a header with title, count and actions, and the table edge to edge, same type, heights, hover, empty and loading states, and row cards on the phone. No box inside a box. Products of an order, stock movements, related lists and the lines of an Arconte document.
- S22 Related lists show what is useful of each object, as its own list does: the orders of a client with number, date, products, total and status; the products of a category with SKU, price, stock and status. A product shows the orders that contain it with their quantity and status; it never says nothing points to it when something does. In an order, the products are not repeated in Relacionados.
- S23 In each related list a person searches, filters and orders by any column (ascending, descending, none) over all its records, not only the ones shown, with the same rules as the main lists (S8-S11 of standard-record-header), without reloading the page and by pages. «Ver todos» opens the main list with that filter. Products of an order and stock movements can be ordered too; movements are filtered by reason and date.
- S24 The icon of the header is larger (48 px, 40 on the phone) and, when the product has a main picture, the picture takes its place (56 px, rounded, whole image).

Forms («Tambien hay que tocar los modales hoy son re scrolleables siento yo, y deberia de ser mucho mas facil»)
- S25 The windows to create and edit a record are easy and short. Creating asks only what is needed to begin (what is required and the few fields people always fill), the rest under «Más datos», closed. Fields go in two columns by their size (a price is not as wide as the window), in the same sections as the record. At 1280x720 creating an order, a product or a client does not scroll, and editing one with its new fields shows its sections at once with at most one short scroll; the title and the buttons are always in sight. On the phone it takes the whole screen, one column, 44 px. The first field has the cursor, Enter goes on, Ctrl/⌘+Enter saves, and closing with something typed asks first. An error takes the person to its field.
- S26 No window asks for what the system knows: the name of an order (it is its number), its state when creating, the slug (from the name) or keys. No English or internal word («Editar Product», «borrador», «Slug»). Titles: «Nuevo pedido», «Editar producto». Selects say their options as the record does. The same rules for every `Modal` of Sellium and Arconte: no scroll inside a scroll, never wider or taller than its content needs.
Standard objects for every door («en un futuro incluso vanti va apoder crear estos pedidos productos o tocar cuaqluier objeto o crearlo. Por eso mismo, estos objetos deberian de ser estandar»)
- S27 What an object is lives once, in the server: its fields, types, options, which are required, defaults, sections, which the system fills, and its rules (SKU, e-mail, stock, steps of an order). The screens, the API, n8n and VantiOS read that description and go through the same validation and the same grants; none has its own list. What a person cannot do by hand, VantiOS cannot do for them, field by field.
- S28 VantiOS already creates, edits, deletes and restores records and moves orders, always asking first. It learns the new fields and steps from that description, creates an order with its products, and says before proposing what is missing or not permitted. A new object or field that an administrator creates works for it without code. Nothing it can do is turned on by this change.

## Tasks
- [x] T0 (S0) Merge of both branches. Risk: item 3. Commit: d393b027.
- [x] T1 (S1-S6) Stock, migration `0089`. Risk: items 1, 2, 3. Commit: 55eee5cb, 30b58e4c.
- [x] T2 (S7-S11) Order. Risk: item 3. Commit: ec102c36.
- [x] T3 (S12-S13) Duplicates. Risk: item 1. Commit: 5781d3c0 (the files shared with T2 are in the previous one).
- [x] T4 Independent verification, contracts, demo.

- [ ] T5 (S14-S15) Pictures and twins. Risk: item 1 (files). Commit:
- [ ] T6 (S21-S24) Tables, related lists and header. Risk: item 3. Commit:
- [ ] T7 (S16-S18) Standard fields, migration `0091`. Risk: items 1, 2. Commit:
- [ ] T8 (S19-S20) Grants of the order steps and read-only sets, migration `0092`. Risk: item 2. Commit:
- [ ] T9 (S25-S26) Forms. Risk: item 3. Commit:
- [ ] T10 (S27-S28) One description of each object, VantiOS. Risk: items 2, 3. Commit:
- [ ] T11 Independent verification, contracts, demo.

## Log
- L1 (user, verbatim) «Okey me gusta, se ve linda, entonces asi se ven los demas objetos verdad? aunque ahora realmente esto es solo arconte no? Ahora vamos por sellium? Y como quedo lo del setup para poder configurar Arconte?»
- L2 The other session keeps working on `feat/security-practices` in `/private/tmp/vantegrate-frontend`: never write there.
- L3 Migration `0088_arconte_void_system_administrator.sql` gives `tool.arconte_void` to the system administrator set (its full list lives in 0084 and in the tenant files); 0084 and 0087 are not edited, since a database may already have them. Stock takes 0089.
- L4 T0: 12 conflicts resolved, six contract shards, unit and 4713 web tests exit 0. `chat_test_real_n8n_failures_are_502` failed once (a call counter shared by parallel tests, untouched by both branches). Old orders with two currencies show «—» in the list: part of T2.
- L5 T1: record writes, orders and adjustments go through one function; a test fails if another file writes the ledger or record data. A new product writes «Stock inicial» at once, so its number also shows in the public catalog, as for any product that already had movements. Going back to the previous API version after publishing could make both numbers differ again: run `scripts/ops/stock-differences.sql` in that case. RED seen against a copy of the base for eight contract tests.
- L6 T2-T3: fmt, clippy, 770 unit, contracts core, records, chat, vantios_a and vantios_c, 4767 web tests exit 0. Migration 0090 rewrites `custom_object_records` (four generated columns) and locks it while it runs: publish at a quiet hour. Going back to the previous API after it answers a 500 to a repeated SKU. `scripts/ops/duplicates.sql` lists today's repeated ones.
- L7 Walk of the demo: quantities change without reloading, shortages, cancel dialog, adjustment, twin customer, repeated SKU and «/» work, no errors. Independent verification: S5 (the grant could be avoided through the records API and VantiOS) and S8 (a typed quantity ignored after another person's change) failed; false twins with placeholder values. S3 now asks for the grant. Ten points in correction.
- L8 Second verification: everything closed but one hole (clearing the stock of a product from before the ledger), fixed with its test. `main` now has the new Setup (PR #136): merged without conflicts. On the result: fmt, clippy, unit, typeshare, the six contract shards, typecheck, lint and 4808 web tests exit 0. The phone list of orders was missing the total: fixed. Nothing published: the user wants it when everything is finished.
- L9 (user, verbatim) «El posible duplicado no deberia aparecer a quien se pareceria? Por cierto, el objeto Pedidos solo tiene esos campos? esta bien? TIpo estos objetos tienen campos que tienen sentidos tenerlos como estandar? En editar producto me deja poner una imagen pero no me deja subir una imagen, como hago esto? Porque para mi tiene mas sentido que permita subir una imagen. Por ciertos ambas aplicaciones tanto sellium como arconte tienen todos los permisos sets? verdad?»
- L10 Fields today: Order has name, customer, status and notes (plus number, date, lines and total). The product has `imageKeys`, a text field, though `POST /api/admin/products/:id/media` exists and no screen calls it. New standard fields wait for the user's choice.
- L11 (user, verbatim) «Si agrega los campos, si separa para tener todo con los permisos sets como deberia. Las tablas como se muestran dentro de un registro no me gusta mucho. En el header, tenemos el producto pero si este producto tuviese una imagen se pondria ahi?. Ademas este icono se ve medio chico quizas. Por cierto los relacionados y todo eso deberia de mostrar bien todo. Los filtros y los sorts tanto asc como desc deberia de funcionar»
- L12 Seen in the demo: related lists have no search, filter nor order; the orders of a client show only name and status; a product inside an order says «Ningún otro objeto apunta hacia este registro»; the products of an order appear twice.
- L13 (user, verbatim) «Tambien hay que tocar los modales hoy son re scrolleables siento yo, y deberia de ser mucho mas facil. Acordate de los permisos tambien porque en un futuro incluso vanti va apoder crear estos pedidos productos o tocar cuaqluier objeto o crearlo. Por eso mismo, estos objetos deberian de ser estandar»
- L14 Measured at 1280x720: new product 1022 px of form in 504, edit product 1008, new client 543. «Editar Product», a visible Slug, an order that requires a name. VantiOS has `records.create`, `records.update`, `records.delete`, `records.restore` and the steps of an order.
- L15 (user, verbatim) «Para si queres paremos, arma el plan y seguimos en otra sesion asi no ocupamos todo el contexto de este»
