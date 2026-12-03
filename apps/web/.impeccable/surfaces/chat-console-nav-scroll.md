---
version: 1
slug: "chat-console-nav-scroll"
primary_target: "chat-console/nav-scroll"
related_targets: ["src/app/(app)/sellium/chat-console/layout.tsx","src/custom/pages/chat/ChatConsoleShell.tsx","src/custom/components/chat/ChatInboxSidebar.tsx"]
---

# Chat Console — keep inbox context when opening a chat

## Scope and mode
Operate. Opening a conversation must not feel like a full page reload or kick the inbox list back to the top.

## Outcome and proof
From `/sellium/chat-console`, click a row mid-list → thread opens on the right, sidebar scroll/filters stay put, URL becomes `/sellium/chat-console/<id>`. Legacy `/chat/inbox/<id>` redirects there.

## Approach
Shared `sellium/chat-console` layout with `ChatConsoleShell` (sidebar). List and thread are sibling pages. Links use `scroll={false}` and the canonical Sellium path.

## Anti-goals
Redesign inbox chrome; client-only selection without URL; deep-link breakage.
