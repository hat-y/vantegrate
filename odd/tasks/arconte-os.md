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
