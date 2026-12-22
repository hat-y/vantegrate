# Setup UI consistency

One look, one order and one behaviour for every Setup page, on phone, laptop and desktop.
Branch `feat/setup-ui-consistency`. Web only: no API, grant or migration changes.

## Specs
- S1: "El hover que tiene cuando apreto cada pagina no me gusta mucho." Sidebar states use one warm family: soft beige on hover, stronger on press, full beige on the current page; no side stripe; same font weight in every state.
- S2: "que haya mucho ordenamiento y organizacion". Breadcrumbs of every page match the sidebar group that contains it (no «Administración», no extra Arconte level). «Próximamente» rows do not take room in the sidebar.
- S3: "si cada pestania que existe en el setup tiene la misma UI y no se diferencian". Header, section card, switch, save bar, field, button, table and empty state come from `core/setup/components/ui`; same content width and accent on every page.
- S4: "cada pagina debe estar bien para el tema del Mobile y Laptop". At 390, 1280 and 1440 px no page scrolls sideways, no text collapses into a narrow column or is overlapped, and controls are at least 44 px high on phones.
- S5: "en los permisos set tampoco hay mucho orden que digamos". «Apps y acciones» shows one app at a time (same list + detail pattern as «Datos») instead of one 6,200 px (laptop) / 14,000 px (phone) scroll; lists of sets and groups are readable on phones.
- S6: Existing behaviour stays: same grants, same saves, same search, same deep links.
- S7: "el azul que tiene el header mayor en el setup es medio confuso el header menor tambien tiene como ese azul". Navy only for the page title, the current page, links and primary buttons; the sidebar shows three levels (group near-black, page gray, current navy).
- S8: "cada tabla del setup sea la tabla por defecto porque sino estamos repitiendo codigo innecesario". Every Setup table is `DataTable` (core/components/ui); `setupTable`/`setupStack` go away; one filter bar and one row menu for the lists.
- S9: What a set, a group or a person can do is ONE component: a grid object x permission, then the apps with their tabs and actions; «sensible» is said once, not per word.
- S10: A group has the tabs of a set (Resumen, Conjuntos y excepciones, Personas) with one save bar.
- S11: VantiOS permissions are collapsible sections with a counter; labels without the «VantiOS ·» prefix; repeated warnings said once per section.
- S12: Sets and groups are created in a modal with the same words («Nombre», «Nombre de API», «Descripción»).
- S13: "todo debe estar acoplado al Celular y a la Laptop. Todo debe ser profesional y con buenos sentidos de jerarquia a nivel visual".

## Tasks
- [x] T1 (S1, S2) Sidebar states, breadcrumbs, «Próximamente» — inline
- [x] T2 (S4, S5, S6) Permission sets: «Apps y acciones» list + detail, phone layout, set and group lists on phones — inline
- [x] T3 (S3, S4) Shared switch and save bar; Arconte pages on the shared primitives — inline
- [x] T4 (S3, S4) Carpetas, Asistente del chat, Apps y pestañas, Usuarios list on the shared primitives — inline
- [x] T5 (S3, S4) VantiOS and Modelo de IA pages on the shared primitives — inline
- [x] T6 (S3, S4) Guard test against local variants; full recapture at 390, 1280 and 1440 px; full web suite — inline
- [x] T7 (S7) Neutral text tone in Setup — inline
- [x] T8 (S8, S13) DataTable in every Setup table; shared filter bar and row menu — inline
- [x] T9 (S9, S13) One abilities grid for set, group and person — inline
- [x] T10 (S10, S13) Group with tabs — inline
- [x] T11 (S11) VantiOS permission sections — inline
- [x] T12 (S12) Create group in a modal — inline
- [x] T13 (S13) Recapture at 390, 1280 and 1440 px, check.sh — inline

## Log
- L1 (user, verbatim): "Quiero que hagas una auditoria de todo el setup y me digas si cada pestania que existe en el setup tiene la misma UI y no se diferencian. Si se ven profesional, a mi me gusta el disenio pero como que algunas paginas no se parecen mucho digamos. Tambien quiero que haya mucho ordenamiento y organizacion asi que por eso mismo se hace la auditoria. El hover que tiene cuando apreto cada pagina no me gusta mucho."
- L2 (user, verbatim): "Okey tambien cada pagina debe estar bien para el tema del Mobile y Laptop, por otra parte en los permisos set tampoco hay mucho orden que digamos. Asi que espero que hayas revisado cada pagina que existe en el setup para poder hacer lo que te pedi"
- L3 Audit evidence (30 screens x 390/1280/1440): permission-sets list overflows the page by 423 px and groups by 383 px at 390 px; «Apps y acciones» is 13,979 px tall at 390 px with the text squeezed into a ~50 px column and 6,222 px at 1280 px; two switch designs, two save bars plus a header button; content width 1120 vs 768 px; Asistente has a duplicated 24 px margin; Carpetas uses the Sellium green accent; controls of 24-38 px on phones in Apps y pestañas, Carpetas, Arconte and Conversaciones; header action order breaks on phones in Arconte. Not seen: a loaded mailbox.
- L4 Commits: T1, T3 and the shared part of T5 in 'one sidebar tone…'; T2 in 'permission sets show one app at a time…'; T4 in 'folders, assistant, menu and people lists…'; T5 and T6 in 'VantiOS pages, empty states and modals…' and the closing commit.
- L5 Evidence: 30 screens x 390/1280/1440 px recaptured with a loaded mailbox and two conversations: 0 px of sideways overflow (before: 423 px and 383 px). «Apps y acciones» went from 13,979 to 2,658 px (phone) and from 6,222 to 1,899 px (laptop). On a phone the save bar was covered by the bottom navigation; it now ends 23 px above it, and a saved change survived a reload. A read-only (managed) set can now open every app and object; before, its list was locked with the switches.
- L6 Tests changed on purpose: the save button is named «Guardar cambios» everywhere, «Próximamente» left the sidebar (it stays on the Setup home), and the permission editor shows one app at a time.
- L7 (user, verbatim): "Lo que siento es que el azul que tiene el header mayor en el setup es medio confuso el header menor tambien tiene como ese azul"; on the mockup: "Me gusta la A, pero tambien en el apartado del app shell o sea donde se eligen las paginas tambien se ve raro el azul porque se ve igual".
- L8 (user, verbatim): "Si me gustaria que avances y ademas tambien que cada tabla del setup sea la tabla por defecto porque sino estamos repitiendo codigo innecesario. Por otra parte acordate que todo debe estar acoplado al Celular y a la Laptop. Todo debe ser profesional y con buenos sentidos de jerarquia a nivel visual porque sino es muy desorganizado. Por eso te dije que audites cada parte del setup."
- L9 Evidence: 16 permission and table screens at 390, 1280 and 1440 px: no sideways overflow of the page and no table that needs sideways scrolling. `PeopleTab` and `GroupPeopleSection` (462 lines each, the same but for the endpoints) are one component; the row menu, the summary of a set, a group and a person, and the create form of a group are shared too. The only `<table>` left is the screen-reader copy of the usage chart.
- L10 Tests changed on purpose: the summary is a grid (the calm rule of T5 stays: no pills, no banner), a group has tabs, its row actions are in the «···» menu, it is created in a modal as «Nombre», and VantiOS permissions open by section without the «VantiOS ·» prefix. The field label «Name» comes from the data of the organization, not from the code.
- L11 Independent verification of the branch (T1-T13, risk item 3): no blocker; DataTable identical with the old props, permissions keep their meaning, other apps keep #0B1058. Fixed after it: plain CSS (`vantios.css`) ignored the neutral tone inside Setup; the object search was missing on phones (S6); the note «VantiOS solo lee…» had no test; the closed console of two mixed apps goes to its first tab again; bigger touch area for the breadcrumbs. Accepted: the initials circle of Conversaciones was dropped so the name fits a laptop.
