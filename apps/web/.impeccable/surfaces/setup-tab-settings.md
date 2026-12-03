---
version: 1
slug: "setup-tab-settings"
primary_target: "setup/tab-settings"
related_targets:
  - "src/core/setup/components/PermissionSetDetail.tsx"
  - "src/core/setup/permissions/tabCatalog.ts"
  - "src/app/api/setup/tab-catalog/route.ts"
  - "src/core/navigation/filterNavByTabSettings.ts"
  - "src/core/components/navigation/mergeNav.ts"
---

# Setup → Tab Settings (Permission Sets)

## Scope and mode
Operate. Admin configures Salesforce-like Tab Settings (Available | Visible) on a Permission Set. Profiles Tab Settings are out of this slice.

## Audience and job
Org admin decides which console tabs a Permission Set makes Available / Visible. Catalog must stay dynamic (static nav + custom-object tabs) so prod needs no Setup code changes for new objects.

## Direction
- Permission Set overview → Aplicaciones → **Configuración de objetos** (lista unificada):
  - **Objetos** → drill-down with object + field + one canonical Tab Settings row.
  - **Tabs sin objeto** (Procesar, A/B Benchmark, Chat Console, …) → same list as Tipo “Tab”; drill-down is Tab Settings only.
- One tab per entity: do not show Clientes + customers duplicates (built-in slug wins; mergeNav skips Customer/Product/Order apiNames).
- Visible implica Available.
- Grant keys: `tab.<app>.<tabSlugNormalized>:available|visible` (hyphens → underscores).
- Enforcement: App Launcher + deep-link; Visible tabs auto-open on “Abrir todas”.
- Fail-open: if the user has zero `tab.*` grants in effective permissions, show all tabs (migration-safe).

## Constraints
- Spanish chrome; product terms Tab Settings / Available / Visible stay English.
- Preserve object/field grants when saving tab matrix (`tab.*` must not be treated as FLS).
- `/auth/me` should expose effective permissions (role ∪ PS ∪ groups − muting) for enforcement.
- No hardcoded tab list in Setup UI.
