# Dynamic Navigation — follow-up

> **Status:** Roadmap (not yet an SDD change). Captured after the
> `add-public-schema-endpoints` and `generic-entity-form` changes so the
> next feature work has a target.

## Problem

After `add-public-schema-endpoints` + `generic-entity-form` shipped, the
front-end can render any custom object via direct URL
(`/sellium/<slug>/<recordId>`). The remaining gap: the **launcher menu**
(`AppLauncher`) does not know about objects created via admin endpoints.
`SELLIUM_NAV` is currently a hardcoded static array in
`src/core/navigation/sellium.ts`.

## What "dynamic navigation" must do

- On `TabsProvider` mount, fetch `GET /api/objects` (the new public
  endpoint) and merge the response with the hardcoded built-ins
  (`Customer`, `Product`, `Order`).
- For each custom object, render a launcher tile with label from the
  schema (`pluralLabel`) and a registered `COMPONENT_KEY` that resolves
  to `EntityScreen` with the right `objectKey`.
- When an admin creates a new object via
  `/api/admin/custom-objects/objects`, the launcher reflects it on next
  session/page load — no deploy.
- When an admin disables or deletes an object, the launcher drops the
  tile on next load.

## Open questions to resolve before writing the proposal

- **Cache strategy.** `SELLIUM_NAV` is currently a constant read once
  per session. Mixing runtime-fetched objects requires either: (a) lazy
  fetch on AppLauncher mount, (b) server-side fetch in `registerNav()`
  keyed by JWT, or (c) bumping back to a build step that queries the
  schema at CI time. Recommendation: (a).
- **Auth model.** Custom-object tiles should respect the user's role
  (`admin`, `agent`, `user`). The current `NavProfile` parameter exists
  in `resolveCoreNavigation` but is ignored. The dynamic path can wire
  it for real: e.g. a custom object is visible only to roles that have a
  permission row in the not-yet-built permissions table, defaulting to
  `user`.
- **Route resolution.** When the launcher emits `openTabOrFocus`, the
  dynamic tile must find a `COMPONENT_KEY` for the object. The simplest
  design: a single `COMPONENT_KEY: "EntityScreen"` is registered and
  `EntityScreen` reads `objectKey` from the route's search params or
  segment. The current static tabs use per-tab keys; the dynamic case
  needs a parameterised one.
- **`pluralLabel` source.** Schema endpoint returns the plural label
  per object. Confirm the front-end's `NavApp.tabs[].LABEL` can hold
  it directly.

## Acceptance criteria sketch (high level)

- Creating a custom object via `/api/admin/custom-objects/objects` and
  seeding it causes the launcher to show its tile on the next session
  refresh — without a deploy.
- Disabling the same object removes the tile on the next refresh.
- The three built-ins (`Customer`, `Product`, `Order`) still appear
  with their original behaviour.
- `tsc --noEmit` clean; vitest `pure` green; the existing tests for
  `SELLIUM_NAV` still pass against the merged shape.
- No new env vars. No Drizzle migration (acceptable to defer RBAC to a
  separate change `add-custom-object-permissions`).

## Suggested first slice

Scope the FIRST PR as "just merge" — no caching, no RBAC, no remap. Just
`AppLauncher` calls `listObjects()` on mount, appends custom tiles
after the static ones. Auth is implicit (you have to be authenticated
to load the launcher). Subsequent PRs add cache + RBAC + manifest.

## Non-goals

- Replacing the entire static `SELLIUM_NAV` with a dynamic-only
  model. Built-ins stay static; only the custom objects tail is
  dynamic.
- Permissions / row-level security on a per-object basis (deferred
  to `add-custom-object-permissions`).
- Drag-to-reorder launcher tiles (a separate UX change).

## Ties to other open items

- This is the **only piece** left for the metadata-driven promise to
  be end-to-end: schema discovery, render, **and** discoverability.
- Once this lands, a fourth custom object (e.g. `Lead__c`) lights up
  with zero PR.

## How to use this file

Copy this file into `openspec/changes/dynamic-navigation/proposal.md`
when you want to start the SDD. Keep this roadmap file as the
`Out-of-scope reminders` source of truth.
