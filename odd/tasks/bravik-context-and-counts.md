# Bravik: keep the context, tell the right numbers

Fixes blocks 1 and 2 of the Bravik audit (2026-12-30). Branch `fix/bravik-context-and-counts`, from `origin/main` ed805e55.
Block 3 (clarity) follows. Block 4 (the reload) goes in `feat/new-version-notice`.

## Specs

- **S1 Open a conversation.** From `?view=mine` (or any view) and/or `?q=`, opening a conversation keeps `view` and `q` in the address, in Sellium and in Arconte; the list keeps that view and search, also after a reload. The way back from the thread to the list keeps them too. "Todas" without a search keeps a clean address.
- **S2 Folder counts.** The count of each folder and of "Sin carpeta" in the console follows what the list is asking for: active view, search and Arconte filters. With "Mías" at 1, "Sin carpeta" must not say 8. Without those parameters `GET /api/chat/folders` answers exactly as before (Setup and the Sellium summary use it).
- **S3 Breadcrumb of a record.** "Productos" goes back to the list as the person left it (`q`, `sort`, `state`, page). It reads `listAsLeft()` when used, not while rendering (no hydration mismatch). With nothing remembered it goes to the plain list. Opening in another tab still works.
- **S4 Footer of a list.** In cursor mode the footer never passes the rows of the page off as the total. With `q=nitrilo` (72 matches, 20 per page) it says "72 registros". When the total is not known and there are other pages it says "20 en esta página". One single page keeps "N registros".
- **S5 Footer of Mesa de entrada.** The pending work stays global (it does not follow the chip), and says so. "Revisión" (chip: `review`) and "para revisar" (footer: `review` + `validated`) no longer name two sets with the same word.
- **S6 Chart of Estadísticas.** The big number is the total of the period by default (9, not 0 for today). It shows a day or week only while the person goes over it with the pointer or the arrows, and returns to the total on leaving, by pointer or by focus.

### Block 3: clarity

- **S7 Tabs say their app.** In the bar of open tabs, a tab of another app than the one on screen shows that app's icon before its name, and its accessible name and tooltip say it («Estadísticas, en Arconte»), before the click. Tabs of the app on screen stay as they are. The console is one screen of both apps: it says nothing. No change in which tabs are shown, their order or where they go.
- **S8 The chosen folder is announced.** Every folder control of the console («Todas», «Sin carpeta» and each folder), on desktop and in the phone sheet, tells a screen reader which one is chosen. Its look does not change.
- **S9 Empty lists have a way out.** `?lowStock=1` without products offers «Quitar búsqueda y filtros» in the empty message too. In Setup, Usuarios with a search or filter and nobody found offers the same, clears both, and leaves the focus on the search box (DESIGN.md, «Foco que no se pierde»). Without a search or filter nothing is offered.
- **S10 Type sizes of Estadísticas.** Nothing under 12 px and no weight over 700 (DESIGN.md §2); numbers and labels keep their hierarchy and nothing is cut at 390 px.

### Folder of the console

- **S11 A folder shows all its conversations.** Choosing a folder or «Sin carpeta» in the console, on desktop and phone, in Sellium and Arconte, asks the server for the conversations of that folder, with the active view, search and Arconte filters, page by page. The first page of a folder that says 40 is its first page, not the few of it that were already loaded in «Todas», and loading more goes on within the folder. «Todas» asks as today. The rows on screen stay while the folder loads, never a flash of an empty list or of «No hay conversaciones»; a late answer of another folder never wins. A chat moved out of the chosen folder leaves the list at once, comes back if the move fails, and a chat moved into it appears. The folder counts (S2) do not depend on the chosen folder. The address does not change.

### What was left

- **S12 The search box says where it looks.** With a folder chosen, its placeholder and accessible name say it («Buscar en Ventas», «Buscar en Sin carpeta», «Buscar en las carpetas elegidas»); without one, «Buscar en todas las conversaciones» as today. The text of Arconte («Buscar proveedor, comprobante o código») does not claim a place and stays.
- **S13 The filter panel looks in every conversation.** Each condition of the console's panel (channel, folder, with the agent or a person, needs a person, closed, name, phone) is asked to the server, page by page, combined with the view and the search, as S11 does for one folder. Several folders or several channels at once, and «está vacío» / «no está vacío» of the folder, too. `GET /api/chat/conversations` accepts several values, comma separated, in `folder` (UUIDs and `none`) and `channel`; one value and no value answer exactly as before, and a wrong one is a 400. A combination that the server cannot answer keeps filtering the loaded rows, and the count says so («N entre las cargadas»), never a plain total. The folder counts follow the panel except its folder condition (S2).
- **S14 No console error in the empty pane.** `/arconte/consola` without a chat open logs «No queryFn was passed as an option…»: it stops, and the pane still tells «Aún no hay conversaciones activas» from «Elegí una conversación», without a request of its own.
- **S15 The new version notice never covers what the person uses on a phone.** With a chat open at 390 px, the reply box, its send button and the way back stay free, also with the keyboard open; on the other screens it stays as it is. It is still seen, and «Actualizar» and closing it still work.
- **S16 «Por estado» of Estadísticas in straight bars, not a ring.** One bar per status, in the order of today, against the total of the period, with its name, its colour as today, its count and its share; the total stays in sight. A status with 0 says 0 and draws nothing; without documents nothing breaks. Same data, no request.
- **S17 «Es alguno de» lets the person choose several.** In the console's panel, that operator on Canal and Carpeta shows every option to tick, one or more, with the keyboard and a screen reader, and 44 px on a phone; what is chosen is asked to the server (S13) and can be read back and changed when the panel opens again. With several folders chosen, each of their chips (and rows of the phone sheet) is the chosen one, and «Todas» is not. The other operators and the panels of the entity lists stay exactly as they are.

## Tasks

- [x] T1 (S3, S4, S5, S6) lists and Arconte, web only. Route: worker A.
- [x] T2 (S1, S2) console, web and backend. Route: worker B.
- [x] T3 whole checks: `scripts/check.sh`, console contract shard, independent verification.
- [x] T4 (S7-S10) clarity, web only. Route: worker.
- [x] T5 (S11) folder filter from the server, web. Route: worker.
- [x] T6 (S12, S13, S14) console, web and backend. Route: worker.
- [x] T7 (S15, S16) notice and bars, web. Route: worker.
- [x] T8 (S17) multiple choice in the console's panel, web, after T6.

## Log

- L1 (user request, verbatim): "Okey", answering "¿Arranco con los bloques 1 y 2 en una rama nueva desde `origin/main`, incluido ese cambio en carpetas?"
- L2 (kept as is, decided in the audit): a search looks in every conversation; "Mías" is not marked while searching; `view=mine` stays in the address so clearing the search returns to it.
- L3 (evidence, before the commits): `scripts/check.sh` exit 0 (7m38s); contracts `CONTRACT_SHARD=chat` exit 0 (reported by worker B).
- L4 (known limits): choosing a folder still filters the loaded rows only; a list without state chips says "N en esta página"; `/api/chat/folders` now rejects invalid list parameters it used to ignore.
- L5 (independent verification): S2-S6 PASS, S1 failed when a row was opened within the 300 ms of the search and the person pressed Back. Fixed with a synchronous `history.replaceState`: 20 of 20 in a real browser, both consoles.
- L6 (native review, approved; two advisories, both fixed): folder counts that fail are «—» and not the ones of another view; on a phone a tap shows its day until touching elsewhere (S6 refined).
- L7 (delivery): two independent PRs from `main`: console and backend (T2, `fix/console-context-and-folder-counts`), lists and Arconte (T1, `fix/list-and-arconte-totals`).
- L8 (user, verbatim): "Si mergea ambos si funcionan y luego sigamos"; #176 and #177 merged. Block 3 starts.
- L9 (left out, a design decision): the ring «Por estado» of Estadísticas; the rule against rings is written for Setup.
- L10 (user, on the before and after captures): "okey me gusta". `scripts/check.sh` exit 0; tabs, empty lists, folders and Estadísticas seen in a browser, 390 px included.
- L11 (user, verbatim): "dale", to making a chosen folder look in every conversation and not only in the loaded ones. T1-T4 are in production (Bravik and Clisa, 2026-12-30 19:24).
- L12 (evidence): in a browser with 190 chats, 70 of them old and in «Ventas»: 70 from the first page, no empty flash with a 900 ms list, a fast switch ends in the right folder, «Sin carpeta» (120) loads its second page within the folder, a move leaves at once and a failed one comes back, view and search combine, phone too. Known: the panel with several folders still filters loaded rows.
- L13 (T5 delivered): #181 merged, in production in Bravik and Clisa 2026-12-30 21:10.
- L14 (user, verbatim): "Hace eso lo de lo sin urgencia para mi hay que tenerlo, los tab cyrcle tampoco estan bien dados". Read as: the five pending items, and the ring «Por estado» to bars (L9 decided).
- L15 (found): the panel filters the loaded rows for every condition, not only for several folders; S13 covers them all.
- L16 (found in T6): «es alguno de» shows a single select, so today nobody can choose several folders; T8 adds it, only for the console. `folder=any` answers «carpeta no está vacía».
- L17 (evidence): `scripts/check.sh` exit 0 on dd81eeb7; contracts `chat` (268) and `core` (716, `rls_isolation` included) exit 0; native review approved without findings. Independent verification with a browser: S12-S16 PASS, S17 failed in one case, «Quitar todo» kept a folder asked with «está vacío» or «es igual a»; fixed with tests, and «no está vacío» no longer marks «Todas».
- L18 (found, there before, not touched): on a phone the top 16 px of the thread header sit under the app header and cut the name.
- L19 (user, verbatim): "Dale y si tambien arregla eso": publish S12-S17, and the cut name of L18. The console pulled up 32 px, the desktop padding, where a phone has 16. Measured at 320, 390 and 639 px: 16 px under the header before, 0 after; from 640 px the same as before.
