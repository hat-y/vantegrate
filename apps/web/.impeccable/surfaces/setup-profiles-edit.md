---
version: 1
slug: "setup-profiles-edit"
primary_target: "setup/profiles"
related_targets:
  - "src/core/setup/components/ProfilesPage.tsx"
  - "src/core/setup/components/PermissionSetDetail.tsx"
  - "src/core/setup/components/ObjectPermissionMatrix.tsx"
  - "src/core/setup/permissions/grantsMatrix.ts"
  - "src/core/setup/permissions/client.ts"
---

# Setup → Profiles editable (role grants)

## Scope and mode
Operate. Org admin edits a Profile (backend role: admin / operator / viewer) with the same Object / Tab Settings / Acciones surfaces as Permission Sets, and saves against the role.

## Audience and job
Admin adjusts the role baseline without only “Aplicar Permission Set”. PS Aplicar/Quitar stays as a shortcut.

## Outcome and proof
Toggle Eliminar / Tab Available·Visible / Chat Acciones on a Profile → Guardar → role GET reflects grants → users with that role see effective perms via `/me`.

## Confirmed decisions
1. **Save model:** direct role grant diff (`allow` / `deny` via existing PUT `/api/setup/roles/:key/permissions`). Omitted keys untouched. Keep Aplicar/Quitar PS.
2. **Eliminar:** independent `*:delete` column in Object matrix on **Profiles and Permission Sets** (decouple from `:write`).

## Direction (reuse incumbent)
- Same matrices as PermissionSetDetail Object Settings drill-down where practical: objects (+ delete), Tab Settings, Feature Acciones.
- Guardar on Profiles writes a diff of catalog-owned keys vs current role grants.
- Spanish chrome; English product terms Tab Settings / Available / Visible / Profiles / Permission Sets.

## Backend
- Role PUT already accepts `customers:delete`, `chat:*`, `tab.*` if keys exist.
- Add PS-style **auto-upsert for `tab.*`** on role permission validate (avoid 400 UNKNOWN_PERMISSION).
- Raise or batch past **max(200)** grants if catalog size requires it.

## Anti-goals
- Redesign Profiles chrome / new Setup IA.
- Full-replace wipe of role grants (must stay patch/diff).
- Editing Permission Set Groups from Profiles.
- Separate “app visibility” key (apps still follow tabs).

## Build order
1. Front: independent Eliminar in `grantsMatrix` + `ObjectPermissionMatrix` (PS + Profiles).
2. Front: ProfilesPage editable matrices + Guardar diff + keep PS apply.
3. Back: tab.* auto-upsert (and cap) on role permissions if needed.
4. Tests for matrix ↔ grants and role diff helper.
