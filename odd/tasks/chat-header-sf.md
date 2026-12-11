# Header de conversación igual que Salesforce

Bring the Sellium chat console conversation header to parity with the Salesforce conversation
console (compact mode), backend data included. Branch: feat/chat-header (worktree
~/projects/vantegrate-chat).

## Specs

- **S1** (user, verbatim): "Tambien en la parte del header dentro de un chat no esta igual que en el de SF"
- **S2** Scope (user answer): "Paridad completa con SF" — front + backend: two rows, identity (avatar with live/closed dot, name with rename pencil, "canal · teléfono", line badge, segment), assignee as a button, Tomar/Devolver, Refrescar, Llamar, ⋮ menu as in SF (multimedia, resumen, carpeta "Archivar en", descartar, ver registro, cerrar/reabrir, opt-out, bloquear), a status strip (Necesita persona, Tenés el control (own only), Cerrada, AI state, rating stars, escalation reason, summary) and the 24 h reply-window strip with countdown; drop the "Con el agente" chip.
- **S3** Fix: web-chat sessions without a phone must not be shown as phone numbers (format.ts formatPhone/getContactDisplay format any 7-15 digit session id).
- **S4** Source of behavior: SF LWC conversationThread (compact branch, html:309-745, js), replyWindow.js, conversationUtils labels; design system tokens only.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Backend: conversation DTO fields + endpoints the header needs (line, segment, reply window, calls, related record, AI state, escalation reason, rating avg/count, close/reopen, discard) | S2, S4 | worker | |
| T2 | Web: two-row header, status strip, 24 h strip, menu, actions; phone formatting fix | S2-S4 | worker | |

## Log

- **L1** (user, verbatim): "Tambien en la parte del header dentro de un chat no esta igual que en el de SF"
- **L2** Explorer comparison (SF compact vs Vantegrate): SF two rows + reply-window strip; Vantegrate one 48 px row (ChatThreadHeader.tsx) with tags; contactSubtitle lost in ChatConversationBody; missing avatar/dot, rename, line, segment, refresh, call, discard, view record, folder, close/reopen, status strip, 24 h strip; "Con el agente" chip extra. DTO (vantegrate-core-types/src/chat.rs:30-77) lacks line, segment, reply window, callsEnabled, related record, AI state/escalation reason, avg rating. Fake phones: format.ts:44-80/176-192 + session_key stored as phone_number for all channels (chat_console.rs:531).
- **L3** (user answers): "Paridad completa con SF"; worktree: "Otro worktree".
- **L4** (user, verbatim): "Si pueden hacerlo tambien" (operators may close and discard conversations) -> bravik operator set granted tool.chat-console-close and tool.chat-console-dismiss in tenants/bravik and deploy/tenants/bravik; production bravik gets them through the permission-set API after deploy.

