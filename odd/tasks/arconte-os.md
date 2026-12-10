# Arconte en Vantegrate OS

Port of Arconte (supplier-invoice intake, AI extraction, validation, review, export, insights) from the
Salesforce project `~/projects/vantegrate-sf` to Vantegrate OS (Next.js web + Rust API). First a mockup
to see and try it, then the real implementation. Branch: feat/monorepo-bootstrap.

## Specs

- **S1** (request, verbatim): "Quiero traerlo para el vantegrate OS lo que viene siendo Arconte pero tendremos que acomodarlo a la vantegrate OS respecto a hacer una maqueta y demas para poder verlo y probarlo."
- **S2** Mockup screens (user selection): "Mesa de entrada", "Revisión de documento", "Insights", "Setup de Arconte".
- **S3** Mockup data: "Sí, facturas argentinas ficticias" (invented suppliers, CUIT and amounts, every status represented; no real data).
- **S4** Intake channels for the first real version: "Subida manual", "WhatsApp", "Email".
- **S5** AI reading: "Vía n8n (como el piloto actual)" (the backend calls the n8n webhook per model, as the T39 pilot does).
- **S6** Source of behavior: the Salesforce implementation (LWC `arconte*`, Apex `Arconte*.cls`, objects `ArconteDocument__c`, `ArconteDocumentLine__c`, `ArconteSettings__c`); org alias `vantegrate` may be queried read-only.
- **S7** The mockup follows Vantegrate OS conventions (DESIGN.md, design-system primitives, no hard-coded colors), not Salesforce Lightning.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Mockup artboards: Mesa de entrada + Revisión de documento (design/arconte-os/01, 02) | S1-S3, S6, S7 | worker A | |
| T4 | Mockup artboards: Insights + Setup de Arconte (design/arconte-os/03, 04) | S1-S3, S6, S7 | worker B | |
| T5 | design.json manifest, canvas open, UX self-check | S7 | inline | |
| T2 | User reviews the mockup; decide v1 scope and data model | S1 | user | |
| T3 | Implementation plan (data model, API, web, n8n, channels) after T2 | S4-S6 | inline | |

## Log

- **L1** (user, verbatim): "Ahora mira, hay que llevar Arconte, arconte esta en un projects que es una scratch org que puse ayer, no recuerdo cual, podemos hacer eso?"
- **L2** Located `~/projects/vantegrate-sf` (SFDX, no git, default org alias `vantegrate`, modified 2026-12-09). Exploration (gentle-ai-explore): SF Arconte = upload/email/WhatsApp/QR intake, AI extraction via named credential + re-read/control, validator (REQUIRED, CUIT check digit, TOTALS, LINES, CAE, DUPLICATE, CONFIDENCE, QR, CONTROL), alerts (future/old date, new supplier, twin, amount, price), review/approve, export xlsx/csv/tsv, Ask (NL -> SOQL), insights, settings with 12 feature toggles. Vantegrate today has only the T39 pilot (POST /api/v1/arconte/process, runs/results, n8n per model, page /arconte/process); no document/line/settings model.
- **L3** (user answers): S1 request; mockup all 4 screens; fictitious Argentine invoices; v1 channels upload + WhatsApp + email; AI via n8n; org may be used read-only.
- **L4** Design route: design/arconte-os/ with one artboard per selected screen (the user asked for the four screens, not alternative directions), 1440x900, Spanish UI, tokens from design/system.md (synced, up to date). Two writers in parallel on disjoint files.
- **L5** Mockup ready in design/arconte-os/ (01-mesa-de-entrada, 02-revision-documento, 03-insights, 04-setup; design.json). Checks: inline scripts parse; Playwright render at 1440x900 with no page errors; 01/03/04 fit the viewport, 02 scrolls (1419px). Tenant name unified to Comercial Sur Austral S.R.L. (CUIT 30-36151743-8). Known deviations: shells differ (01/02 icon rail, 03/04 labeled sidebar); models shown in Setup (SF hides them) and a separate control model for n8n; NewLook omitted; Spanish texts translated by the workers (the org labels were English). Next: T2 user review on the canvas.
- **L6** (user, verbatim): "Pero para esa maqueta que me pasaste no se parece en nada a la Vantegrate OS como la tenemos hyo, fijate bien". Cause: the workers copied the compact chat console artboard shell (icon rail) instead of the real app. Real shell (screenshots of production in design/arconte-os/reference/): white top bar with the Vantegrate logo, "Aplicaciones" launcher, centered search with ⌘K, settings gear, user name/role and avatar; a beige app bar with the app icon+name and centered tabs (active tab underlined in navy); beige page background; centered content (~1216px); page title in the navy display font with actions on the right ("Papelera de reciclaje", "+ Nuevo"); list views are a white rounded card with a search bar plus "Filtros" and "Columnas"; dashboards use white KPI cards with icon circles and trend pills. Redo all four artboards as an "Arconte" app inside this shell (tabs: Mesa de entrada, Insights; review = record page; Setup under the Setup area).
- **L7** Mockup redone in the real shell (both workers mirrored AppShell, ActiveAppBadge, GlobalSearch, EntityList, EntityDetail*, StatusPath, Setup sidebar from apps/web). Rendered at 1440x900 with no page errors and compared by eye with design/arconte-os/reference/*.png: same top bar, beige app bar with Arconte + tabs Mesa de entrada / Insights, title + actions, list card with search/Filtros/Columnas, Dashboard-style KPI cards, Setup with Búsqueda rápida sidebar. Known differences: Outfit font and the logo wordmark approximated (no external assets), gear links straight to Setup, launcher apps are placeholders, KPI cards taller (extra hint line), Setup forms use switches that the real Setup pages do not have.
- **L8** (user, verbatim): "Por que esta en ingles lo de insight? en detales del comprobante esta como mal proporcionado y dimensionado algunas cosas, no veo como se ve la subida de archivos, y ademas cuano llega por whatsapp o por email se veria en Sellium?" Answers: WhatsApp -> "Se ve en la conversación de Sellium" (the message with the file shows in the Sellium console with an Arconte card that opens the document; Arconte replies in the same conversation); Email -> "También como conversación en Sellium" (email becomes a Sellium channel: a separate, large feature to plan apart); tab name -> "Estadísticas". Review page problems seen in the render: the original-document preview is a small cut-off box with tiny text and a blank gap (QR cut), English badges WARN/ERROR/OK and raw codes (TOTALS, CAE...) dominate, uppercase labels unlike the real forms, dates in US format (06/18/2026), oversized status pills. Reference of the real Sellium console added: design/arconte-os/reference/live-console.png (note: its tab still says "Chat Console" in English).

