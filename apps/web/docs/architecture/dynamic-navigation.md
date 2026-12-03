# Dynamic Navigation Architecture

Companion to `docs/architecture/entity-form.md`. Documents how the launcher
discovers custom objects from the backend and routes dynamic-tail tiles to
`EntityScreen`.

---

## 1. Metadata Ownership

The backend (`bravik-back`) is the single source of truth for custom-object
metadata. The `GET /api/objects` endpoint (exposed by the
`add-public-schema-endpoints` change and routed through the BFF proxy at
`src/app/api/objects/[...path]/route.ts`) returns `ObjectDefinition[]`.

On the client, `useLauncherNavigation` (a React hook) fetches `/api/objects`
directly from the browser. On the server, `resolveCustomNavigation` calls
`customObjectsClient.listObjects()` through `backServerFetch`.

**No build-time query, no codegen, no Drizzle migration.** The fetch is
runtime-only; every mount or cache window hydrates fresh.

---

## 2. Merge Seam

`src/custom/components/navigation/mergeNav.ts` contains the pure,
deterministic merge function:

```
mergeCustomObjectsIntoNav(staticNav, customObjects, now) → NavApp[]
```

**Rules:**

- Deep-clones `staticNav` (never mutates).
- Appends one `NavTab` per **active** (`isActive !== false`) custom object to
  `SELLIUM_NAV.tabs`, after the five built-in tabs.
- `COMPONENT_KEY` is always `"EntityScreen"` — no per-object branches.
- `LABEL` priority: `pluralLabel` > `label` > `apiName` (trimmed).
- `ID` format: `tab-dynamic-<objectKey>` (encodes the objectKey so the route
  handler can decode it without enlarging the `NavTab` contract in `core/`).

### Slug Derivation

```
slug = pluralLabel
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')   // strip diacritics
  .replace(/[^a-z0-9_]+/g, '-')       // non-alphanumeric runs → dash
  .replace(/^-|-$/g, '')              // trim
```

When `pluralLabel` is empty, falls back to `apiName.toLowerCase()` through
the same pipeline.

### Collision Table

| Input `apiName` | Input `pluralLabel` | Derived `SLUG` | Disposition |
|---|---|---|---|
| `Ticket__c` | `Tickets` | `tickets` | Fresh, appended. |
| `Pedido__c` | `Órdenes de Pedido` | `ordenes-de-pedido` | Diacritics stripped. |
| `Custom__c` | `""` | `custom__c` | `apiName` fallback. |
| `DynCustomers` | `Customers` | `customers` | **Dropped** — collides with built-in `customers`. |
| `LeadA__c` | `Leads` | `leads` | First wins. |
| `LeadB__c` | `LEADS` | `leads-2` | Case-insensitive collision → suffix. |
| `LeadC__c` | `Leads!!` | `leads-3` | Non-alphanumeric collapsed → suffix. |

---

## 3. Route Resolution

The dynamic route handler at `src/app/(app)/[appName]/[tabKey]/page.tsx`
uses `resolveCustomNavigation` (instead of the legacy `resolveCoreNavigation`)
to resolve the merged nav.

| `tab.ID` pattern | Dispatch path | Registry? |
|---|---|---|
| `tab-sellium-customers` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-sellium-products` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-sellium-orders` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-sellium-chat-console` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-sellium-comparator` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-arconte-process` | `getRegisteredComponent(tab.COMPONENT_KEY)` | Yes (static) |
| `tab-dynamic-*` | `resolveDynamicTab({ appName, tabKey, tab })` | **No** (bypass) |

`resolveDynamicTab.tsx` extracts `objectKey` from the tab ID, calls
`bindEntityScreen(objectKey, tabKey)` (the existing closure factory from
`src/custom/registry.custom.ts`), and renders via `React.createElement`.

---

## 4. Cache Strategy

### Server (`customNavigation.ts`)

```ts
const cachedListObjects = unstable_cache(
  async () => listObjects(),
  ['custom-objects:list'],
  { revalidate: 30, tags: ['custom-objects:list'] },
);
```

- **Primitive:** Next.js 16 `unstable_cache`.
- **TTL:** 30 seconds.
- **Tags:** `['custom-objects:list']` — ready for `revalidateTag()` on
  admin mutations (future: `add-custom-object-permissions`).

### Client (`useLauncherNavigation.ts`)

- **In-memory cache** per hook mount, keyed by mount-scoped ref.
- **TTL:** ≤ 30 seconds (`cachedAt + 30_000 > Date.now()`).
- **`refresh()`:** Exposed for explicit invalidation (e.g. after admin
  creates/disables an object).
- **`visibilitychange`:** Re-fetches when the tab regains visibility and the
  cache window has expired.

### Resilience

Both server and client return static-only nav (the five built-in tiles) on
fetch failure. No throw, no white screen — the launcher stays usable when
the BFF is degraded.

---

## Out of Scope

- Per-object RBAC (parked at `add-custom-object-permissions`).
- Drag-to-reorder launcher tiles.
- Build-time schema query.
- Modification of `src/core/navigation/sellium.ts` or any `src/core/` file.
