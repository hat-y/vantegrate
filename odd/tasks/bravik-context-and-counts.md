# Bravik: keep the context, tell the right numbers

Fixes blocks 1 and 2 of the Bravik audit (2026-12-30). Branch `fix/bravik-context-and-counts`, from `origin/main` ed805e55.
Out of scope: block 3 (tabs, empty states, type sizes) and block 4 (the reload, to be measured apart).

## Specs

- **S1 Open a conversation.** From `?view=mine` (or any view) and/or `?q=`, opening a conversation keeps `view` and `q` in the address, in Sellium and in Arconte; the list keeps that view and search, also after a reload. The way back from the thread to the list keeps them too. "Todas" without a search keeps a clean address.
- **S2 Folder counts.** The count of each folder and of "Sin carpeta" in the console follows what the list is asking for: active view, search and Arconte filters. With "Mías" at 1, "Sin carpeta" must not say 8. Without those parameters `GET /api/chat/folders` answers exactly as before (Setup and the Sellium summary use it).
- **S3 Breadcrumb of a record.** "Productos" goes back to the list as the person left it (`q`, `sort`, `state`, page). It reads `listAsLeft()` when used, not while rendering (no hydration mismatch). With nothing remembered it goes to the plain list. Opening in another tab still works.
- **S4 Footer of a list.** In cursor mode the footer never passes the rows of the page off as the total. With `q=nitrilo` (72 matches, 20 per page) it says "72 registros". When the total is not known and there are other pages it says "20 en esta página". One single page keeps "N registros".
- **S5 Footer of Mesa de entrada.** The pending work stays global (it does not follow the chip), and says so. "Revisión" (chip: `review`) and "para revisar" (footer: `review` + `validated`) no longer name two sets with the same word.
- **S6 Chart of Estadísticas.** The big number is the total of the period by default (9, not 0 for today). It shows a day or week only while the person goes over it with the pointer or the arrows, and returns to the total on leaving, by pointer or by focus.

## Tasks

- [x] T1 (S3, S4, S5, S6) lists and Arconte, web only. Route: worker A.
- [x] T2 (S1, S2) console, web and backend. Route: worker B.
- [x] T3 whole checks: `scripts/check.sh`, console contract shard, independent verification.

## Log

- L1 (user request, verbatim): "Okey", answering "¿Arranco con los bloques 1 y 2 en una rama nueva desde `origin/main`, incluido ese cambio en carpetas?"
- L2 (kept as is, decided in the audit): a search looks in every conversation; "Mías" is not marked while searching; `view=mine` stays in the address so clearing the search returns to it.
- L3 (evidence, before the commits): `scripts/check.sh` exit 0 (7m38s); contracts `CONTRACT_SHARD=chat` exit 0 (reported by worker B).
- L4 (known limits): choosing a folder still filters the loaded rows only; a list without state chips says "N en esta página"; `/api/chat/folders` now rejects invalid list parameters it used to ignore.
- L5 (independent verification): S2-S6 PASS, S1 failed when a row was opened within the 300 ms of the search and the person pressed Back. Fixed with a synchronous `history.replaceState`: 20 of 20 in a real browser, both consoles.
- L6 (native review, approved; two advisories, both fixed): folder counts that fail are «—» and not the ones of another view; on a phone a tap shows its day until touching elsewhere (S6 refined).
- L7 (delivery): two independent PRs from `main`: console and backend (T2, `fix/console-context-and-folder-counts`), lists and Arconte (T1, `fix/list-and-arconte-totals`).
