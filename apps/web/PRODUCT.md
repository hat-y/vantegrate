# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary users are contracted client users working inside their organization-specific console, and the Vantegrate team acting as administrators.

These users work in an authenticated desktop-style workspace where they switch between apps, open tabs, and complete operational tasks such as reviewing dashboards, working with entity records, and using specialized tools exposed by each client fork.

## Product Purpose

Vantegrate OS provides a reusable core console that each client deployment can extend without replacing the shared shell. It gives users a single authenticated workspace for navigating apps, opening tabs, and accessing product-specific tools and data through a consistent console experience.

Success means client users and administrators can complete day-to-day work inside one stable workspace while the platform team keeps the core architecture maintainable across forks.

## Positioning

Vantegrate OS is not a single client app. It is a reusable multi-app, multi-tab console shell that can be customized per client while preserving a shared core architecture, navigation model, authentication boundary, and workspace behavior.

Sellium is one app inside that product, not the whole product.

## Operating Context

The product is a web console built on Next.js App Router. It uses an authenticated shell with apps, tabs, role-gated navigation, route handlers as a BFF layer, and a workspace model that persists open tabs across navigation.

Client-specific behavior lives in `src/custom/`. Shared mechanisms such as authentication, navigation, registry resolution, tabs, and reusable shell behavior live in `src/core/`.

The current live product model includes:

- a login flow backed by a session cookie
- a dashboard entry point
- app and tab navigation inspired by Salesforce-style consoles
- product-specific tools such as Sellium surfaces and specialized workflows like comparator and document-processing flows

## Capabilities and Constraints

- The shell resolves navigation and page rendering through app/tab definitions and component registry keys.
- Authentication and protected access are enforced through middleware, verified session cookies, and server-side boundaries.
- The repository enforces a strict `src/core/` versus `src/custom/` split so client extensions do not replace the reusable core unnecessarily.
- This repository is an existing codebase, so the stack is already established by the implementation and does not need a delegated greenfield choice.
- Responsive scope remains open. The current product behaves like a desktop-style console; future work should preserve that assumption unless the product owner explicitly broadens mobile requirements.
- Navigation data is intended to remain configurable and client-specific, while the shell behavior remains shared.

## Brand Commitments

- Product name: `Vantegrate OS`
- Preserve the distinction between the platform product (`Vantegrate OS`) and any app inside it (for example `Sellium`)
- Preserve existing logo assets already used by the product shell and login surface
- Preserve Spanish as the current live UI language unless a product decision changes it
- Color system (console): OS primary / main text navy `#0B1058`; muted text `#5C6470` (AA on white/canvas); workspace secondary bar warm paper `#F5F0E8`; page canvas warm wash `#F7F5F1` (not pure white); elevated surfaces `#FFFFFF`
- Type: Outfit (`font-display`) for titles/brand; Inter (`font-body` / default `font-sans`) for UI chrome and body
- Sellium Chat Console keeps its delivered emerald accent (`#12B886` / soft `#D1FAE5`) scoped to chat surfaces via `data-accent="sellium"`, while the Vantegrate OS shell stays navy
- Values live as design tokens, not hardcoded per surface

## Evidence on Hand

- Existing product shell, login page, and workspace implementation in the repository
- Technical architecture docs under `docs/architecture/`
- Product framing in `README.md`, including the reusable core-template model
- Existing assets referenced by the app, including current logo files

Absent evidence that future work must not fabricate:

- no confirmed external marketing claims
- no confirmed customer testimonials or case studies
- no confirmed pricing, licensing, or deployment promises for end users

## Product Principles

- Preserve a single coherent workspace where users move between apps and tabs without losing context.
- Keep the core shell reusable across clients, and push client-specific policy and composition to extension seams instead of forking the foundation.
- Treat authentication, permissions, and server boundaries as product behavior, not implementation detail.
- Distinguish the platform product from the apps it hosts so future work does not collapse the shell into a single client module.
- Favor durable operational clarity over one-off customization when product decisions affect multiple client forks.
