---
version: 1
slug: "chat-console-filters"
primary_target: "chat-console/filters"
related_targets: ["src/core/components/chat/ChatInboxSidebar.tsx","src/custom/components/entity/FilterPanel.tsx","src/custom/lib/filterOperators.ts"]
---

# Chat Console → Salesforce-like conversation filters (medio)

## Scope and mode
Operate. Operators triage the inbox with compound criteria (campo · operador · valor), reusing the EntityList FilterPanel stack without saved views or turning conversations into a registry object.

## Audience and job
- **Operator:** find the right chats fast (channel, HITL, priority, folder, closed, name/phone) without leaving the Sellium Chat Console sidebar.
- **Not for:** admins configuring folder rules (that stays in Setup → Carpetas).

## Outcome and proof
A funnel control opens FilterPanel. Applying criteria filters the conversation list. Folder chips remain the spatial shortcut for membership; status triage (priority / HITL / channel) lives in the panel only. Empty/filtered states stay clear (“Sin resultados”).

## Confirmed decisions
1. **Fidelity: medio** — reuse `FilterPanel` + `filterOperators` (+ AND logic v1) with a **synthetic FieldDefinition catalog** for conversation fields. No view_preferences / saved list views. No full EntityList URL SSoT requirement for v1 (local draft + apply is OK; optional URL later).
2. **No status shortcut chips** — Todos / Sin asignar / Prioridad removed; they duplicated the FilterPanel (and collided with folder “Todas”). Folder rail chips stay. Panel criteria that map to `folderId` still sync the folder chip.
3. **Field catalog (v1):** channel (picklist), isHumanInTheLoop (boolean), needsHumanIntervention (boolean), isClosed (boolean), folderId (picklist from org folders + “Sin carpeta”), displayName / phoneNumber (text like). Rating out of v1 unless already on DTO in this branch.
4. **Evaluation:** client-side over the loaded page first; map to server params when available (`folderId`, `onlyNeedsHuman`) so future pagination does not silently lie.
5. **Logic: AND only** — no Y/O / lógica personalizada in the panel for chat v1 (hide or lock to implicit AND).
6. **Reuse, not fork:** import FilterPanel/Trigger from custom entity; do not duplicate the criteria UI. Adapter owns Conversation → FieldDefinition + criteria → predicate/query.

## Direction (reuse incumbent)
- Extend `ChatInboxSidebar` header: funnel next to search (same grammar as EntityListToolbar).
- Sellium accent (`data-accent="sellium"`), Spanish copy.
- Keep move-to-folder and folder admin work untouched.

## Anti-goals (v1)
- Saved views / view_preferences for chat.
- Treating conversations as a Setup custom object.
- Full server filter engine parity with custom-objects `filter[field__op]`.
- Redesign of thread composer or HITL controls.
- Bringing back status chips above the folder rail.

## Build order
1. Synthetic conversation field catalog + criteria→predicate adapter (unit tests).
2. Wire FilterPanelTrigger into ChatInboxSidebar; sync folder chips ↔ overlapping criteria.
3. Optional: push mappable criteria to listConversations query params.
4. Surface brief + smoke (empty, one criterion, folder chip + panel combo).

## Settled
- AND-only; no custom filter logic / Y/O in chat filters v1.
- Status chips distilled out once folders + FilterPanel shipped.
