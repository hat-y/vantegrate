---
version: 1
slug: "setup-console-features"
primary_target: "setup/console-features"
related_targets:
  - "src/core/setup/components/PermissionSetDetail.tsx"
  - "src/core/setup/components/FeaturePermissionMatrix.tsx"
  - "src/core/setup/permissions/featureCatalog.ts"
  - "src/core/setup/permissions/tabCatalog.ts"
---

# Setup → Console feature permissions (Permission Sets)

## Scope and mode
Operate. Admin edits Tab Settings + feature grants for console tools (A/B Benchmark, Chat Console, Procesar, …) in the same Object Settings drill-down used for objects.

## Audience and job
Org admin configures what a Permission Set can see (Available/Visible) and do (feature `:read|:write|:run|:send`) for console tools that are not CRM objects.

## Direction
- Unified Object Settings list: objects + console tabs.
- Object drill-down: Tab Settings + object/field perms.
- Console-tab drill-down: Tab Settings + feature permission matrix for that tool.
- Feature keys are backend-owned; front catalogs in `featureCatalog.ts` until a BFF catalog exists.
- Same Guardar persists tab + feature grants without wiping object/field grants.

## Confirmed feature map (front)
- `comparator` ← tab `comparator`: read, run
- `chat` ← tab `chat-console`: read, send, take_control, return_control — see [chat-console-actions](chat-console-actions.md)
- `process` ← tab `process`: read, run
- `assistant_runtime`: read, write (no nav tab yet)

## Constraints
- Spanish chrome; product terms Tab Settings / Available / Visible stay English.
- Do not invent feature actions the backend does not seed/enforce.
- Fail-open for Tab Settings when no `tab.*` in effective perms.
- Profiles Tab Settings / feature matrices remain out of this slice unless asked.
- Backend must seed `chat:read`, `chat:take_control`, `chat:return_control`, `process:read`, `process:run` (and keep existing comparator/assistant/`chat:send` keys) or PS save will 400 UNKNOWN_PERMISSION.
