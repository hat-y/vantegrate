---
version: 1
slug: "create-form-lookups"
primary_target: "create-form-lookups"
related_targets: ["src/custom/components/forms/LookupField.tsx","src/custom/components/entity/CreateEntityButton.tsx","src/custom/components/entity/FieldRenderer.tsx","src/custom/lib/customObjectsClient.ts"]
---

# Create form → related lookup dropdowns

## Scope and mode
Operate. Ensure every object with related FK fields shows a searchable combobox of existing related records on Nuevo/Editar. No inline create of related records; no free-typed IDs.

## Outcome
Nuevo Pedido → Cliente and Producto are dropdowns of existing Customer/Product records (LookupField + ModelCombobox, selection-only).

## Approach
1. Front: hydrate options for `kind: lookup` and for stale `*Id` text FKs whose target object exists; FieldRenderer/FieldView use LookupField when options are present; LookupField commits only catalogue picks.
2. Back: `seedBuiltinObjects` reconciles existing objects — upgrades Order `customerId`/`productId` from text→lookup + `objectApiName`; CLI seed delegates to the same module.
3. Anti-goals: create-related-at-will, redesign form chrome, multi-select.

## Proof
Open Nuevo Pedido with Products/Customers in DB → combobox lists labels; save stores UUID; typing a non-matching string does not invent a product.
