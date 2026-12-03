# Entity Form — Architecture

> Canonical reference: `openspec/changes/generic-entity-form/spec.md` (REQ-GEN-001..013).

## 1. Metadata ownership

The **backend** (`custom-objects` module in `bravik-back`) is the single source of
truth for schema metadata (object definitions, field definitions, valid kinds,
display order). The front-end reads schema exclusively through the server-only
`customObjectsClient`:

- `listObjects(): Promise<ObjectDefinition[]>` — enumerates registered custom objects.
- `listFields(apiName: string): Promise<FieldDefinition[]>` — returns ordered field
  metadata for a given object (sorted by `displayOrder`).

Both helpers include a **thin, Zod-free client-side schema validator** at the
response boundary (REQ-GEN-002 / REQ-GEN-008d). A malformed backend response
throws a typed `CustomObjectError` with code `SCHEMA_VALIDATION` before any
component receives the payload.

No component under `src/custom/components/entity/` reads schema from any other
source. Adding a new object or field requires only backend data changes; zero
front-end component code changes.

## 2. Component boundaries

| Component | Decision | Responsibility |
|-----------|----------|----------------|
| `FieldView` | Client | Read-only presentation: truncation, badges, links, fallbacks. |
| `FieldWidget` | Client (untouched) | Edit/create widget. No `readOnly` flag; REQ-NEG-002 enforced by test. |
| `FieldRenderer` | Server | Per-field dispatcher: `switch (field.kind)` routes to `FieldView` (view) or `FieldWidget` (edit/create). `assertNever` in `default` branch guards exhaustiveness (REQ-GEN-008a). |
| `EntityForm` | Client | Record surface (view / edit / create). Receives serialized fields + record from `EntityScreen`. Dispatches submit through a Server Action (`submitEntityAction`). **Never branches on `objectKey`** — enforced by `entityFormArchitecturalGuard.test.ts` (REQ-GEN-009). |
| `EntityList` | Server | Paginated metadata-driven listing. Columns from `listFields()`, rows from `listRecords()`. Click-through links to record surface. |
| `EntityScreen` | Server | Top-level composition surface. Owns `<Suspense>`, reads Next.js 16 `searchParams`, resolves `mode`, fetches schema + record, and composes `EntityList` / `EntityForm` + `EntityExtension`. Extension dispatch via `EXTENSION_REGISTRY` map — never an `if/else` on `objectKey`. |
| `EntityExtension` | Client | Declarative sibling for per-object behaviour. Closed union prop `objectKey: 'Order'`. Rendered by `EntityScreen` as a sibling of `EntityForm`. NOT a function child; NOT an imperative slot (REQ-NEG-005). |

**Key rule:** `EntityForm` is a record surface only. It never renders a list,
never calls `EntityExtension`, and never branches on `objectKey`. Per-object
behaviour lives in declarative siblings composed by `EntityScreen`.

## 3. Extension seam

The extension seam is a **declarative sibling component** selected by a closed-union
key. The contract:

- `EntityExtensionProps.objectKey` is the closed union `'Order'`. Adding a new
  value (e.g. `'Invoice'`) requires widening the union AND adding a matching
  case in the component's `switch`.
- The component receives `recordId` and optionally `record: RecordEnvelope`.
- `EntityScreen` owns the extension slot: it checks `EXTENSION_REGISTRY[objectKey]`
  and renders the matching component as a sibling of `EntityList`/`EntityForm`.
- Function children and imperative slots are forbidden (REQ-NEG-005). The
  sibling's rendered output is its only contribution.

### Order status state machine

For `objectKey="Order"`, `EntityExtension` renders action buttons derived from
`record.data.status`:

| Current status | Available transitions |
|---------------|----------------------|
| `borrador`    | Confirmar (disabled, pending backend), Cancelar |
| `confirmado`  | Enviar, Cancelar |
| `enviado`     | Entregar |
| `entregado`   | Terminal — no actions |
| `cancelado`   | Terminal — no actions |

Each button calls a dedicated `'use server'` action from
`EntityExtension.actions.ts`, which calls `customObjectsClient.patchRecord`
with the target status. The legacy `orders/actions.ts` remains byte-identical
(REQ-NEG-004).

## 4. Governance policy

The governance policy (REQ-GEN-008a..d) is encoded as named regression tests:

| Rule | Test |
|------|------|
| **REQ-GEN-008a** — `FieldDefinition` exhaustiveness | `FieldRenderer` uses `switch (field.kind)` with `assertNever(field)` in the `default` branch. A new `FieldKind` value causes a TypeScript compile error. Verified by `FieldRenderer.test.tsx`. |
| **REQ-GEN-008b** — Explicit defaults for required fields with missing `defaultValue` | `defaultValueFor(field)` in `fieldDefaults.ts` maps each `FieldKind` to a typed constant. Verified by `fieldDefaults.test.ts` (13 cases). |
| **REQ-GEN-008c** — Unsupported `field.kind` fails loud in tests, degrades gracefully in UI | The `UnsupportedFieldBadge` renders `"campo no soportado todavía"` with `data-testid="unsupported-field"`. The `unsupportedKind.test.tsx` test asserts the badge is visible in the rendered output. |
| **REQ-GEN-008d** — Client-side schema response validator | Thin validator at the `customObjectsClient` boundary throws `CustomObjectError(SCHEMA_VALIDATION)` on shape mismatch. Verified by `customObjectsClient.test.ts` (malformed-payload path). |

Additionally, the **architectural guard** (`entityFormArchitecturalGuard.test.ts`)
is the mechanical enforcer: it greps `EntityForm.tsx` for forbidden per-object
tokens (`'Customer'`, `'Order'`, `'Product'`, `'customers'`, `'orders'`,
`'products'`, `'apiName='`) and fails the build on the first match. This ensures
the "no per-object branches inside `EntityForm`" rule is mechanically enforced,
not just documented.

---

*Last updated: generic-entity-form PR-3 (extension + migrations).*
