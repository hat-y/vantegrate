# Sellium and Arconte on one UI

Same look and pieces as Setup in every Sellium and Arconte screen, and every screen usable from a phone browser. Second of three PRs from the apps audit (errors shipped in #134; technical wording is next).
Branch `feat/apps-ui-consistency`. Everything in `core`, web only: no API, grant or migration changes, nothing under `tenants/`.

## Specs
- S1: "ver sus coherencias visuales asi como hicimos aca" (Setup). One page header: `PageHeader` (core/components/ui), 24 px display font, same description and action row in Panel, Estadísticas, Mesa de entrada, record lists and Mi perfil.
- S2: Arconte document on a phone: title, state and every action are visible and can be pressed; «Aprobar» is never outside the screen; no field label is cut («Punto de venta», «No gravado / exento»); the state path shows the current step.
- S3: Record lists (Clientes, Productos, Pedidos, Categorías, any custom object) use `DataTable` and `DataTablePagination`, the platform default. No second table implementation. One count line, not two. Sorting, selection, bulk delete, row menu, saved views, column picker, filters and cursor paging keep working.
- S4: Default columns are the useful ones and fit a 1280 px laptop: no internal identifiers (Slug), no long texts (Descripción, Resumen, Detalle, Notas); whoever wants them adds them with «Columnas». Saved views and `?fields=` are respected as they are. Rows are one line high: currency shows its code («ARS»); amounts align right.
- S5: On a phone each record is a compact block: name, state, row menu and the two or three fields that have a value; empty fields are not listed.
- S6: One number card (`MetricCard`) for Panel and Estadísticas.
- S7: The console renders the same on server and browser (no hydration error) and its empty state is the same in Sellium and Arconte.
- S8: "todo visual por ahora web nada es mobile pero debe de estar listo para por lo menos verse bien en celu". At 390 px: no sideways scroll, nothing cut or overlapped, page controls at least 44 px high. At 1280 and 1440 px: 36 px controls, as in Setup.
- S9: Existing behaviour stays: grants, saves, deep links, shortcuts, tests ids others read. No technical wording change (next PR).
- S10: Setup home («Configuración»): "ese apartado puede ser mejor ? Porque no me gusta mucho como esta". Redesigned from a direction the user picks; desktop, laptop and phone.
- S11: Console: "me permite mover la anchura del historial de los chats me gustaria que se vea la animacion de cuanto se mueve". The list and the chat follow the pointer while dragging.
- S12: Tabs: "las tabs no es que se mueven correctamente a veces, muchas veces se quedan en el lugar, su animacion de mover no se ve muy bien". The dragged tab follows the pointer, the others make room with a smooth shift, and it lands where it was dropped, every time, first and last position included.
- S13: "en el mobile se pueden cerrar tabs? o no? Asi como en el web". From a phone the person sees the open tabs, goes to one and closes it, with the same rules as on the web.

## Tasks
- [x] T1 (S1) `PageHeader` — inline
- [x] T2 (S2, S8) Arconte document review on phones — worker A
- [x] T3 (S3, S4, S5, S8) Record lists on `DataTable` — worker B
- [x] T4 (S1, S6, S7, S8) Panel, Estadísticas, Mi perfil, console — worker C
- [x] T5 (S8, S9) Guard test, DESIGN.md, recapture at 390, 1280 and 1440 px, check.sh — inline
- [x] T6 (S12, S13) Tab dragging and open tabs on phones — worker
- [x] T7 (S11) Live list width in the console — inline
- [ ] T8 (S10) Setup home — moved to its own PR, after the user picks the design

## Log
- L1 (user, verbatim): "Ahora podes ver las aplicaciones tipo Sellium y Arconte y ver sus coherencias visuales asi como hicimos aca? Acordate siempre tambien mobile y laptop. [...]"
- L2 (user, verbatim): "Pero es todo visual por ahora web nada es mobile pero debe de estar listo para por lo menos verse bien en celu, eso esta bien?"
- L3 (user, verbatim): "Claro igual todo esto va en core"
- L4 Evidence before (demo, 390 and 1280 px): the four actions of a document cover its title and push «Aprobar» off screen; Productos shows 11 columns, five empty, and wraps the currency on three lines; list footers say the total twice; Mi perfil title is 30 px and Panel uses the body font; phone controls of 16-38 px; hydration error in `ChatViewBar` (server draws it open at 216 px, browser at 68 px).
- L5 Decision: titles stay at 24 px, the size already approved in Setup, not the 28 px of DESIGN.md section 2.
- L6 Commits: T1 c245b962; T2 e483f62f; T4 b5ef4eb6; T3 and T5 d20acce2.
- L7 Evidence after (demo, 17 screens at 390 and 1280 px, six at 1440 px): no control under 44 px at 390, no sideways scroll at any width, no hydration or page error; the only 404 is the seeded document that has no file.
- L8 Fixed on the way: a document Arconte could not read said «Listo para aprobar»; a search without results said «Creá el primero»; an order showed the product identifier instead of its name and the price in cents («Precio (centavos)»).
- L9 Not in this PR: «Nueva carpeta» in the console stays at 25 px on desktop; the row checkbox label carries the record id for screen readers (technical wording PR).
- L10 (user, verbatim, after seeing the before/after): "Cuando apreto setup aparece configuracion, ese apartado puede ser mejor ? Porque no me gusta mucho como esta. Todo setup y todas las apps entonces ya estan en el apartado mobile? Y en el mobile se pueden cerrar tabs? o no? Asi como en el web. Por cierto en la consola me permite mover la anchura del historial de los chats me gustaria que se vea la animacion de cuanto se mueve. Encima tambien las tabs no es que se mueven correctamente a veces, muchas veces se quedan en el lugar, su animacion de mover no se ve muy bien, no me gusta mucho"
- L11 Diagnosis: `ChatListDivider` keeps the dragged width to itself and only commits on release. `WorkspaceTabBar` uses native HTML drag with a thin line, no movement, and drops without a target or over the other group are ignored. Phones have a fixed bottom bar and an apps sheet; the open tabs pile up in the store with no way to see or close them.
- L12 Setup home directions in `design/setup-home/`: 01-directorio (everything in one view), 02-estado (what to review and live values), 03-tareas-y-areas (tasks first, areas in tabs); each at 1280 and 390 px. Waiting for the pick.
- L13 Found while testing T7 in a browser: the divider drag was cancelled by the native drag of the chat link beside it (already in production); fixed at `mousedown`.
- L14 (user) "Ninguno me gusto" about A, B and C: too much text at once, generic, repeats the side menu, and the card and icon style. Asked which outcome: "Haceme todos los visaules esos". Added 04-con-aire, 05-mi-empresa, 06-directo, 07-como-el-telefono and 08-ventana-rapida.
- L15 T6 root causes: drop index counted the dragged tab; drops outside the bar or over the pinned group were ignored; equal `openedAt` gave no new position; a second window wrote its old order back. The worker edited `app/(app)/AppShell.tsx` (the surface named a path that does not exist); accepted. Left: hidden duplicate tabs when a saved screen key differs, and pin state does not reach another open window.
- L16 (user): "Me gusta muchisimo el G, podes mostrarme como quedaria todo asi? Ademas del inicio del setup?" Chosen direction: 07-como-el-telefono. Navigable prototype of all Setup in `design/setup-como-telefono/`.
- L17 (user): "Publiquemos lo hecho pero este setup literal cambia todo lo que tengo hoy en vantegrateos, o sea no se parece en nada a vantegrateos. Por que lo harias asi? Por otra parte me gusto tambien quizas una combinacion del estilo libre con este. Pero por ejemplo aca me cambia hastae l fondo que supongo que esta bien para que combine los colores pero decis que esta bien??" Decision: this PR ships without the new Setup (T8 moves to its own PR). The next design keeps the real shell, warm canvas and palette, and mixes the air of 04-con-aire with the list of 07.
- L18 Shipped: PR #135 merged to main 59e5d2ac. The Setup redesign continues in its own branch and document.
- L19 (user, verbatim): "Me gusta como el color que quedaron en los resumenes pero realmente se ve mal porque no estamos combinando nada, esto lo podemos mejorar de alguna manera? El resumen por que tiene ese icono? Y si yo entro a configuracion estaria bueno que se muestre mas cosas respecto a las empresas y me gusto eso de configuraciones que se entraron. Me gusta el azul en los resumenes pero no estamos haciendo buena combinaciones" New design `design/setup-combinado/` (15 artboards: company summary, apps summary, one per app, usage, first phone screen): one navy panel per screen, the rest white on the warm canvas; gold marks one thing; app colours only identify apps; the gauge icon is replaced by the company mark and a bar chart. Waiting for approval.
- L20 (user, verbatim): "Fijate que uno dice modelo de ia y hay varias UI que son asi como medias vacias, esto no me gusta mucho se ve medio feo o le cambiamos la distribucion de esas UI o hacemos algo pero esta me gusto mucho mas. En el de correo si hay mas casillas como se veria? Por cierto en SF hay algo mas que tienen en el tema este de correos que nosotros deberiamos de tener?" `design/setup-combinado/` is the preferred direction and was reworked in place (48 artboards). Merged: the per-app «Modelo de IA» pages into one «Modelos de IA»; «Código fiscal» into «Lectura y aprobación»; «Pantallas y exportación» into «Canales y exportación»; «Moneda» into «Datos de la empresa». Settings pages get a right column with the effect of the settings. Mailboxes: cards up to 3, table with search and filters from 4.
- L21 Salesforce comparison (Email-to-Case help pages): it has allowed senders and what to do with the rest, owner/priority per address, replies from the client's address with verified domain (DKIM), and downloadable email logs. We have none of these per mailbox (outgoing mail is T6 of `email-intake.md`). Shown in the mailbox artboard with the label «Propuesta»; not approved, not in scope until the user says so.
