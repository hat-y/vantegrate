---
version: 1
slug: "setup-permisos"
primary_target: "setup/permisos"
related_targets:
  - "src/core/setup/components/PermissionSetsPage.tsx"
  - "src/core/setup/components/PermissionSetDetail.tsx"
  - "src/core/setup/components/PermissionSetGroupsPage.tsx"
  - "src/core/setup/components/PermissionSetGroupDetail.tsx"
  - "src/core/setup/administracionSection.ts"
  - "src/app/api/setup/object-catalog/route.ts"
  - "src/app/api/setup/permission-set-groups/route.ts"
---

# Setup → Permisos

## Scope and mode
Operate. Admin-only Setup for Permission Sets, Permission Set Groups, and Profiles.

## Audience and job
Org admin manages Salesforce-like Permission Sets / Groups with Vantegrate chrome.

## Direction
- Permission Sets: overview → Configuración de objetos (lista unificada de objetos + tabs del console) → drill-down; Administrar asignaciones (users).
- Permission Set Groups: overview → Permission Sets (components add/remove) → Administrar asignaciones (users). Create = Etiqueta + API Name + Descripción; components after.
- Profiles: role matrices (admin|operator|viewer) with apply/remove Permission Sets.
- Page H1/subtitle follow the active drill-down pane.

## Constraints
- Assignment of a Permission Set or Group is to Users (not Profiles).
- Users have `is_active` for Activo/Inactivo; inactive users cannot receive new assignments.
- Object Settings catalog is dynamic from `object_definitions` + fields via `GET /api/setup/object-catalog`.
- Groups reuse bravik-back `/api/permission-set-groups` (components + user membership + assignments list). Muting Permission Sets are out of scope for this Setup slice.
- UI chrome is Spanish (Usuario nav, Etiqueta, Buscar, Nuevo, Guardar, Cancelar, Editar, Clonar, Eliminar, Administrar asignaciones). Product terms Permission Set / Permission Set Group / API Name / Profiles stay.
