---
version: 1
slug: "chat-console-rating"
primary_target: "chat-console/rating"
related_targets:
  - "src/custom/components/chat/ConversationRating.tsx"
  - "src/custom/pages/chat/inbox/[conversationId]/page.tsx"
  - "src/custom/components/chat/ChatInboxSidebar.tsx"
  - "src/app/api/chat/rating/[id]/route.ts"
---

# Chat Console → conversation star rating

## Scope and mode
Operate. Operators rate conversations 1–5 and see the latest rating in the thread header and inbox.

## Outcome
Click stars (needs `chat:send`) → POST rating event → refresh shows real value. Unrated chats show empty stars in the thread; inbox only shows stars when rated.

## Contract
- Back ConversationDto includes `rating: number | null` (latest Rating event).
- POST `/api/chat/conversations/:id/rating` already exists; front BFF `/api/chat/rating/[id]`.
