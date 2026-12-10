# UI en español e Inicio

Every user-visible text of Vantegrate OS in Spanish (Argentina), and replace the fake "Dashboard General"
home with an "Inicio" built from the tenant's enabled apps. Branch: feat/monorepo-bootstrap.

## Specs

- **S1** (user, verbatim): "Si todo lo que este en ingles debe estar en espaniol"
- **S2** Approach (user answer): "Auditoría primero, después corrijo todo" — first the complete list of English user-visible texts per screen with the proposed translation for the user to review, then fix everything with tests.
- **S3** (user, verbatim): "por cierto el panel entiendo yo que aca deberia de ser el panel de sellium pero si no hay ninguna app activa que podriamos poner?"
- **S4** (superseded by S6) Home (user answer): "\"Inicio\" con las apps habilitadas (Recomendado)" — like the Salesforce home: cards of the apps the company has (Sellium, Arconte…) with their real summary (e.g. "3 conversaciones sin asignar", "5 facturas para revisar") and the last records viewed; each app keeps its own "Panel" inside; with no apps: "Tu empresa todavía no tiene aplicaciones habilitadas; pedile al administrador" and, for admins, the shortcut to Configuración. No invented numbers anywhere.
- **S5** Already done in this request: "Chat Console" -> "Consola de chat" (web labels, Setup, permission catalog, backend navigation seed for new tenants; existing tenant renamed through the admin navigation).

- **S6** (user, verbatim): "No me gusto el Inicio realmente, para que sirve este inicio? Porque acordate que no todos van a tener sellium en si". Decision: "Entrar directo a la app (Recomendado)" — like Salesforce, each profile has a default app and on login the user lands on that app's Panel (or the last app used); the "Aplicaciones" selector switches apps; there is no general Inicio, only a "sin aplicaciones" screen when the company has none. The fake /dashboard is removed.
- **S7** Landing app (user answer): "Última usada (o la predeterminada)" — the user enters the last app they used; the first time, the default app of their profile (configured per profile in Configuración, like Salesforce).
- **S8** Panels (user answer): "Panel de Sellium con datos reales" — Sellium's Panel shows real figures from the database (conversations without assignee, needing a person, orders to confirm, etc.), no invented data; Arconte uses its Estadísticas tab as entry.
- **S9** Gear (user answer): "Sí, ocultarla" — users without the Setup permission do not see the Configuración gear.
- **S10** Default app (user answer): "Por grupo de conjuntos de permisos" — each permission set group defines its initial app; if a user belongs to several groups, the first one by order wins (order = group label alphabetical, documented and shown in Setup). Profiles stay out of the app (earlier decision). S7 then reads: last used app, else the default app of the user's first group with one, else the first app the user can see, else "sin aplicaciones".
- **S11** Sellium Panel definitions (user answer): "Stock mínimo por producto" — each product has a "Stock mínimo" field; low stock = available stock ≤ minimum. "Pedidos por confirmar" = orders created and not yet confirmed.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | "Consola de chat" rename (web + seed + bravik tab via admin API) | S5 | inline | |
| T2 | Audit: English user-visible texts per screen with proposed Spanish | S1, S2 | explorer | |
| T3 | User reviews the audit list | S2 | user | |
| T4 | Apply translations + tests | S1, S2 | worker(s) | |
| T5 | Inicio mockup (superseded by S6; design/inicio kept as history) | S3, S4 | design | 1a4def6 |
| T6 | Backend: group default app (migration + admin API + /me defaultAppSlug), product minimum stock, Sellium panel summary endpoint | S7, S8, S10, S11 | worker | |
| T7 | Web: landing (last used -> group default -> first app -> sin aplicaciones), remove fake dashboard, sin-aplicaciones page, Setup field for the group default app, product minimum stock field | S6, S7, S9, S10 | worker | |
| T8 | Web: Sellium Panel tab with real figures (+ add the tab to bravik via admin API) | S8, S11 | worker | |
| T9 | Remaining backend problem details in Spanish | S1 | worker | |

## Log

- **L1** (user, verbatim): "Si corregi tambien eso" (answer to fixing "Chat Console" in the real app).
- **L2** (user, verbatim): "Si todo lo que este en ingles debe estar en espaniol, por cierto el panel entiendo yo que aca deberia de ser el panel de sellium pero si no hay ninguna app activa que podriamos poner?"
- **L3** Observation: production /dashboard ("Dashboard General") shows invented figures ($124,500.00 ingresos, 1,240 clientes, 854 pedidos, 142 productos) on an empty tenant. Sellium's app tab is "Dashboard". Answers recorded in S2 and S4.
- **L4** Audit (explorer, T2): English concentrated in the fake dashboard (~45 strings/figures), Setup permissions (~35: Permission Sets, Permission Set Groups, Muting, Tab Settings, Key, Available, Tab), shell/login/pages (~12: "Volver al Dashboard", "Pestañas del workspace", "Unknown icon", "Breadcrumb", "Vantegrate Logo", "Vantegrate OS Console Template v1", "No Autorizado"), chat/arconte (~8: "Volver al inbox", "root", "Backend inicializando", model notes), BFF errors with "Backend:" and missing accents, problem.ts falling back to English backend titles ("Not Found"), en-GB time format in chatInterventionWindow, Bravik roles/profiles in DB (CEO, Operator, Default, System Administrator). Coverage gaps to check in T4: tabCatalog, objectCatalog, fieldCatalog, full chat/assistant trees, tenants/globex, tabs-config pinned "Dashboard", AppLauncherGeneric, other Rust problem details.
- **L5** (user answers, T3): permission terms -> "Traducir (Recomendado)" (Conjuntos de permisos, Grupos de conjuntos de permisos, Silenciado, Configuración de pestañas); Bravik roles/profiles -> "Sí, desde la administración" (Director general, Operador, Predeterminado, Administrador del sistema via the admin API + tenant file); words -> "servidor / bandeja de entrada / trabajo"; template leftovers -> "Dejar el pie del login traducido" ("Consola de Vantegrate OS" without "Template v1"; the "Descargar Reporte" button goes with the fake home in T5).
- **L6** T1 done: rename committed; checks tsc 0, eslint 0, vitest 2485 passed (navigation snapshot updated), run-rust green, e2e 52/52 with the new label. Production: bravik tab renamed via PATCH /api/v1/admin/navigation/apps/sellium/tabs/chat-console (200; /api/v1/navigation returns "Consola de chat"). Web deploy carries the Setup/permission texts.
- **L7** T5 mockup in design/inicio/ (01 con apps, admin; 02 sin apps, usuario/admin toggle; 03 solo Sellium nuevo con primeros pasos). Real shell from the validated Arconte artboards; rendered with Playwright, no errors; parent reviewed 01. Open points for implementation: real per-app counts need summary endpoints per app; gear hidden for non-admins (worker's assumption, matches setup:manage gating); "Vistos recientemente" needs a recent-records source.
- **L8** (user, verbatim): "No me gusto el Inicio realmente, para que sirve este inicio? Porque acordate que no todos van a tener sellium en si" -> S6 (enter directly into the app).
- **L9** (user answers) S7 last-used/default app, S8 real Sellium Panel, S9 hide the gear for non-admins.
- **L10** Explorer map for T6: login and / redirect to /dashboard (login page, middleware, app/page.tsx, safeNextPath, me.ts, many tests); no last-used app anywhere; profiles.default_app_slug exists but unused and profiles have no app grants/route/UI; chat views/counts gives Sin asignar/Necesitan persona/Con el agente/No leídas/Abiertas; no orders-by-status, customers/products totals or low-stock aggregate; Sellium has no Panel tab; gear already hidden without setup:manage (needs an AppShell test); fake dashboard files and tests listed; empty navigation shows nothing. User answers S10, S11. Production: bravik permission sets renamed (Administrador del sistema, Operador) via PUT /api/v1/permission-sets/{key}, roles renamed (Director general, Operador) via PATCH /api/v1/roles/{key}; verified by listing. The "Default" profile has no route/UI (not user-visible). i18n part 1 deployed (backend-cd 48609087710, web-cd 48609094268).

