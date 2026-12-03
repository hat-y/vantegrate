---
version: 1
slug: "chat-console-dates-hitl"
primary_target: "chat-console-dates-hitl"
related_targets: ["src/custom/components/chat/ChatThread.tsx","src/custom/components/chat/MessageComposer.tsx","src/custom/pages/chat/inbox/[conversationId]/page.tsx"]
---

# Chat Console → fechas en hilo + ventana HITL 24h

## Scope and mode
Operate. Refinement inside Sellium Chat Console thread + composer. Incumbent chrome stays; no new Setup surface.

## Audience and job
Operator in an open conversation: scan when messages happened (like WhatsApp), and know whether they can still take human control before clicking.

## Outcome and proof
1. **Fechas estilo WhatsApp en el hilo** — day separators between message groups (`Hoy` / `Ayer` / `dd de mmmm de yyyy`); each bubble keeps `HH:mm` from `sentDate`. List sidebar timestamp can stay as today (out of scope unless we touch it for consistency later).
2. **Ventana 24h visible en el composer** — front mirrors back `isLiveForIntervention(lastMessageDate)`:
   - Outside window + HITL off: **Tomar control** disabled; short banner/helper above controls: “Pasaron más de 24 h desde la última actividad. No se puede tomar el control.”
   - Outside window + HITL on: **Devolver control** still allowed (matches back).
   - Inside window: current take/return behavior.
   - No list chip “Fuera de ventana” in v1 (date in thread is enough context; expired state lives next to the action).
3. API errors for >24h map to the same Spanish copy (no raw English ConflictError).

## Take control — current truth
It **does work** end-to-end when:
- JWT has `chat:take_control` (re-login after RBAC seed),
- `lastMessageDate` is within 24h,
- PUT `/api/chat/hitl/:id` succeeds.
Today the UI does **not** pre-check the window: the button stays clickable and fails after the fact (often with a generic error). This brief closes that gap.

## Confirmed UX for “ventana vencida”
Soft inline notice above the composer + disabled take button. Not a modal, not a list badge, not a countdown timer in v1.

## Anti-goals
- Changing the 24h backend rule or cooldown.
- Redesigning bubble colors / HITL chrome.
- Day separators in the inbox list.
- Countdown “quedan X horas” (nice-to-have later).

## Targets
- `src/custom/components/chat/ChatThread.tsx` — separators + keep bubble time
- `src/custom/components/chat/MessageComposer.tsx` — live-window gate + copy
- Shared tiny helper for 24h / relative day labels (front-only mirror of back window)
- Conversation page must pass `lastMessageDate` (or equivalent) into composer

## States
- Live / expired × HITL on/off × missing take/return/send grants
- Empty thread (no separators)
- Messages spanning midnight / multi-day history
