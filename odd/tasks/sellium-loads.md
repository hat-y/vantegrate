# Earlier loads in Sellium, and VantiOS brings an Excel in

Branch `feat/sellium-loads` from `main` d76417ea. Builds on `odd/tasks/sellium-excel.md` (the import itself).
Nothing is pushed or deployed without the owner's word.

## Specs
- S1 «Cargas anteriores»: «si VantiOS va a poder cargar cientos de registros, tiene que ser fácil encontrar cada carga y deshacerla». In the page «Traer productos/clientes de un Excel», under the choice of the file, the person sees their own finished loads of that object, newest first: file name, when, how many were created and updated, and whether it was undone. Opening one shows the page of the finished load that exists today, with «Deshacer la carga».
- S2 The list holds what can still be opened: the loads of that person (nobody else's, no other company's) that have not expired (30 days since they were saved). Drafts are not in it. It asks the same grant as the import, `tool.sellium-import:execute`, and the read permission of the object. No loads: no section. If the list cannot be read, the page still lets the person choose a file and says the list could not be read, with a way to retry.
- S3 VantiOS: «1. Le pasás el Excel en el chat. 2. VantiOS lo revisa y te dice cuántos son nuevos, cuántos se actualizan y qué filas tienen problemas. 3. Guarda solo cuando confirmás, y te deja deshacerlo.»
- S4 VantiOS needs two permissions: «el de la acción de VantiOS **y** el de la pantalla. Así, VantiOS nunca puede hacer algo que esa persona no podría hacer a mano, y podés dejar que alguien cargue Excel sin que lo haga por VantiOS.» Own grant, plus `tool.sellium-import:execute` and create/edit of the object and its fields.
- S5 VantiOS uses «esos mismos pasos y controles» of the import: reading, review, save all or nothing, and undo; no second path that writes.

## Tasks
- [x] T1 (S1, S2) list of earlier loads, backend + web. Route: worker. No migration.
- [x] T2 (S3) VantiOS takes `.xlsx` and `.csv` attachments. Migration 0108 (0107 belongs to feat/agent-lab-cases). Route: worker, after T1.
- [x] T3 (S3-S5) action `sellium.import` of VantiOS: propose, confirm, link to undo. Same migration for the grant. Route: worker, after T2.
- [x] T3b corrections of L7. Route: the same worker.
- [x] T4 independent verification of T2 and T3 (migration, grants, writes by the thousand), browser walk, `check.sh`, contracts. Route: gentle-ai-verify.

## Design of T2 and T3
- The model never reads the cells. For a sheet it is told, fenced as untrusted like the other attachments, the file name and, per sheet, its name, how many rows, and which FIELDS OF THE SYSTEM the server recognised in its columns, as products and as customers (labels of the system, never text of the file; L7): enough to tell products from customers. The reading, the columns and the figures are the server's.
- Reading a file takes the existing reading turn of `sellium_import`, before any transaction. Same limits as the import (10 MB, 10.000 rows, 100 columns); `.xls` is refused with the text that explains how to save it as `.xlsx`.
- Tool `sellium.import`, own grant `tool.vantios-sellium-import:execute`. Arguments: `object` (Product or Customer), `file` (name, optional; default the newest sheet), `on_existing` (update or skip; default update). The file is looked for by the server among the sheets THIS person attached to THIS conversation, also in earlier messages. No id comes from the model.
- Propose: makes the same draft the screen makes and plans it. The card says the file, how many are new and updated, which categories would be created, how many rows are left out and the first ones with their problem, and links to the review in the screen (`/sellium/<slug>/import?load=<id>&step=review`) to correct them. Nothing to save: it says so and proposes nothing.
- Stored payload: the id of the load and the expected figures; never cells. Problem texts carry values of the file, so what is stored and shown follows the rule the other cards have for hidden fields.
- Confirm: grants asked again; the same `save_load` of the screen, in the confirming transaction, holding the claim of the load, the turn of the company and `large_write`. The reading turn is taken before the transaction opens. Changed figures (new, updated, or categories to create; L7), busy or in progress: refused, nothing saved, and the action can be confirmed again. Confirming twice, or after saving it in the screen, never loads twice.
- Commit without an answer: it is not said that nothing was saved; the load is where to look.
- Undo: the closing message links to the load, where «Deshacer la carga» is (S1 lists it too).
- The grant goes to «Administrador del sistema» alone, like the import; the tomls of the tenants and the catalogue of Setup carry it.

## Log
- L1 Owner, 2026-12-26, after «Primero haría **Cargas anteriores** […] ¿Arranco por ahí y después sigo con VantiOS?», verbatim: «Si seria eso». Before, verbatim: «Por cierto esto le agregaste permisos sets ? Para que Vanti en algun momento pueda usarlos?»
- L2 Decisions: the list lives in the import page and not in a new screen (one place, reached from «Nuevo → Muchos, desde un Excel o CSV»). VantiOS brings in; exporting through VantiOS was not proposed and stays out.
- L3 T1 built: `GET /api/v1/sellium/imports?object=` and «Cargas anteriores» under the choice of the file. RED and GREEN seen; contracts shard `core` whole, exit 0 (port 3977); web tests of the folder 68/68. Pending: a look in a real browser and on a phone width (T4).
- L4 T2 and T3 go to one worker, one after the other: they share `sellium_import` and the migration.
- L5 T1 is 67e892b4; whole web suite 5543 in green. T2 and T3 built in one commit (they share the migration and the split of `sellium_import`): contracts core, records, vantios_a, vantios_b and vantios_c exit 0; `cargo test --workspace` 856; web 5551. `vantios_base` used 205 of its 300 s: alarm raised to 600 (lesson 7).
- L6 Known: a sheet WITHOUT titles gives its first row as titles to the model (numbers and addresses with @ are dropped, names are not). A proposal counts as one of the five drafts of the person.
- L7 Independent verification of e08ab270 and native review (approved, six advisories). To correct: (F1) with lines above the titles, or without titles, cells reached the model as «titles»: from now on it is told recognised fields of the system instead of text of the file, which also closes L6; (F2) the number of categories to create was not compared at the confirmation; (F3) a clear refusal (403) was shown as «No sabemos si se guardó»; (F4) the confirmation of VantiOS had 30 s and the save of the screen 180 s; (R4-001) with both reading turns taken, sending a message with a sheet failed whole. Passed: grants, isolation, never twice, locks, 0108 over data and with the previous API, the screen unchanged, 10.000 rows in 1,2 s. Accepted: a proposal counts as one of the five drafts, like a file brought in the screen; the refusal then is clear and saves nothing.
- L8 L7 corrected; the six with a test (RED seen except the time-out and two sheets). core 671, vantios_a 118, vantios_b 244, vantios_c 40, web 5554, all green. F4 gives 180 s to the confirmation of every VantiOS action: the deadline cannot tell which one it is.
- L9 Corrections verified again: the six pass. Accepted (low): if the person edits the draft and the categories to create are the same number with other names, what is created is what they typed. Applied: `messagesRef` in a layout effect (lesson 13).
- L10 Browser walk on a local copy (attach, card, approve, list, load, earlier loads, undo; the last ones and a load of customers at 390 px, no overflow). Found and corrected: after approving, the list behind the panel still said 0; it now refreshes for this action. What was sent to the simulated model holds no cell. Not tried with a real model.
- L11 Attachments of VantiOS are off by default: Setup > VantiOS > General > «Permitir adjuntos», and each person needs «Adjuntar archivos». Without them the paperclip is not there.
- L12 `check.sh` whole in green over 697fb79d. Native review of the corrections approved; three advisories left as they are: without a recognised column the rows told to the model count the titles; the revoked edit has no contract test (the verifier tried it); the 180 s are for every action (L8). Waiting for the owner: try it and say whether to publish. To publish: backend first (migration 0108), then web; `deploy/tenants` changes, so a `provision` run starts and is not to be approved without looking at it.
