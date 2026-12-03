---
version: 1
slug: "chat-console-actions"
primary_target: "chat-console/actions"
related_targets:
  - "src/custom/components/chat/MessageComposer.tsx"
  - "src/core/setup/permissions/featureCatalog.ts"
  - "src/core/setup/components/FeaturePermissionMatrix.tsx"
  - "src/core/auth/useEffectivePermissions.ts"
---

# Chat Console → operator action permissions

## Scope and mode
Operate. Org admin grants fine chat actions on the Chat Console row in Setup → Object Settings (Acciones). Operators see/hide or disable controls from effective permissions; APIs enforce the same keys.

## Audience and job
- Admin: decide who can read inbox, send replies, take HITL, return to bot.
- Operator: complete only the actions their PS/profile allows.

## Outcome and proof
Without a grant: control missing or disabled + API 403. With grant: same UX as today. `/auth/me` already exposes effective keys.

## Confirmed v1 keys
| Key | Label (Setup ES) | UI | API |
|-----|------------------|----|-----|
| `chat:read` | Ver | Inbox / thread / poll | GET conversations, messages, related reads |
| `chat:send` | Enviar | Composer send | POST …/messages |
| `chat:take_control` | Tomar control | HITL ON | PUT …/human-in-the-loop `true` |
| `chat:return_control` | Devolver control | HITL OFF | PUT …/human-in-the-loop `false` |
| `chat:configure_agent` | Configurar agente | Inbox gear → personality sheet | POST …/published/personality |

## Seed (backend)
- Upsert all four keys.
- **operator** PS/role: all four.
- **admin**: all (existing pattern).
- No separate Supervisor PS in v1.

## Setup UX
Extend Chat Acciones in `featureCatalog` / FeaturePermissionMatrix (same drill-down as today). No new Setup screen. Spanish chrome; English product terms where already used.

## Chat Console UX
- Gate Tomar control / Devolver / Enviar from `useEffectivePermissions`.
- **Tomar control** lives in the thread header (top-right); composer is input + send only.
- Prefer hide when no grant; disable + short reason only if state would confuse.
- Fail-open only when `/me` permissions set is empty (existing nav convention); once any chat keys exist, enforce strictly for those actions.

## Anti-goals (v1)
- `chat:hitl` single key (rejected — two keys confirmed).
- close-intervention, rate, update_display_name (API may exist; no UI / no Setup row yet).
- mute, assign agent, escalate beyond HITL.
- New BFF catalog endpoint.
- Redesign Chat Console chrome.

## Build order
1. Backend: seed + enforce (blocker for Setup save UNKNOWN_PERMISSION and real security).
2. Front: catalog rows + composer/inbox gating + 403 handling.
