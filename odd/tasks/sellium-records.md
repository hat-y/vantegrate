# Sellium: one stock, the order at a glance and no duplicates

Parts 4, 5 and 6 of the plan in `odd/tasks/sellium-arconte-audit.md` (branch `audit/sellium-arconte`, findings F1-F7), on the standard record.
Worktree `/private/tmp/vantegrate-sellium`, branch `feat/sellium-records` = `feat/standard-record-header` + `feat/frontend-practices` (new Setup, currency per order line). Mockups: `design/standard-record/`.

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

## Tasks
- [x] T0 (S0) Merge of both branches. Risk: item 3. Commit: d393b027.
- [x] T1 (S1-S6) Stock, migration `0089`. Risk: items 1, 2, 3. Commit: 55eee5cb, 30b58e4c.
- [x] T2 (S7-S11) Order. Risk: item 3. Commit: ec102c36.
- [x] T3 (S12-S13) Duplicates. Risk: item 1. Commit: 5781d3c0 (the files shared with T2 are in the previous one).
- [x] T4 Independent verification, contracts, demo.

- [ ] T5 (S14-S15) Pictures and twins. Risk: item 1 (files). Commit:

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
