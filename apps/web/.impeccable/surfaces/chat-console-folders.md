---
version: 1
slug: "chat-console-folders"
primary_target: "chat-console/folders"
related_targets:
  - "src/core/components/chat/ChatInboxSidebar.tsx"
  - "src/core/components/chat/chatFolderDnD.css"
  - "src/core/setup/components/ChatFoldersPage.tsx"
  - "src/custom/pages/chat/inbox"
  - "src/custom/lib/chatClient.ts"
---

# Chat Console → configurable conversation folders

## Scope and mode
Operate. Org admin defines folders; operators browse/filter by folder and place conversations; optional auto-rules assign on match.

## Audience and job
- **Admin:** create/rename/reorder/archive folders so the inbox matches the org’s work queues (Ventas, Soporte, VIP, …).
- **Operator:** find chats by folder, move a conversation into the folder they need, trust auto-rules for inbound triage.

## Outcome and proof
Sidebar lists folders (with counts) under search + FilterPanel. Selecting a folder shows only its conversations. Move action updates membership. Org folders: right-click (desktop) or long-press (touch) → Renombrar / Eliminar. Archiving a folder clears `folderId` on its chats (they return to Sin carpeta) and bumps unfiled count. Todas and Sin carpeta reorder with the rail (order persisted locally; org folder relative order still PATCH sortOrder). A rule (e.g. channel=Whatsapp or needsHuman) can auto-place new/updated chats.

## Confirmed decisions
1. **Who defines folders:** gated by Permission Sets via `chat:manage_folders` (create / reorder / rename / archive / rules). Default seed grants it to **admin** and **operator** so day-to-day chat users can reorder and add folders from the inbox rail; revoke or grant per PS as needed. Setup → Carpetas still lives under admin Setup chrome.
2. **Membership:** Operator chooses placement (manual move). **One folder per conversation** in v1 (+ “Sin carpeta”). Multi-label/tags out of v1.
3. **Auto-rules (v1):** Yes — simple rules (channel, priority/HITL flags, maybe closed) → target folder. Manual move overrides until another rule fires (document: last-write wins; no complex rule engine).

## Direction (reuse incumbent)
- Extend `ChatInboxSidebar`: folder rail under search + funnel; status shortcut chips distilled out (priority / HITL live in FilterPanel).
- Setup surface for folder CRUD + rule list (admin), Sellium chrome, Spanish UI.
- Back: `chat_folders`, `conversation_folder_id` (or join), `chat_folder_rules`; list filter `folderId`; move + folder CRUD APIs; `chat:manage_folders` for config, `chat:read`/`chat:send` for use/move as appropriate.

## Anti-goals (v1)
- Personal per-operator folders.
- Nested folder trees.
- Multi-folder tags.
- Full Salesforce Omni routing / skill-based queues.
- Redesign of thread composer or HITL.

## Build order
1. Back schema + folder CRUD + conversation.folderId + list filter.
2. Front sidebar folders + move UI + BFF.
3. Setup admin config UI for folders.
4. Auto-rules table + evaluate on create/update conversation (and Setup UI for rules).
5. Permission key `chat:manage_folders` — Setup Feature matrix + role seed (admin + operator); BFF + back enforce the same key.

## Settled (implementation)
- Rule evaluation: on conversation create + inbound write, and after HITL toggle / close intervention (last-write wins vs manual move).
- “Sin carpeta” is a real folder filter chip alongside org folders.
