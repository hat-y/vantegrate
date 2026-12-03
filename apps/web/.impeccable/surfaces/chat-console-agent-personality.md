---
version: 1
slug: "chat-console-agent-personality"
primary_target: "chat-console/agent-personality"
related_targets: ["src/custom/components/chat/AgentPersonalityControl.tsx","src/custom/pages/chat/ChatConsoleShell.tsx","src/core/components/chat/ChatInboxSidebar.tsx","src/core/setup/permissions/featureCatalog.ts","src/custom/lib/assistantPersonalityActions.ts","src/custom/components/assistant/PersonalityPromptLibraryEditor.tsx"]
---

# Chat Console — agent personality gear

## Scope and mode
Operate. Client operators change the live agent's name, tone, and personality from Chat Console without opening Setup.

## Audience and job
- Client operator / org admin: tune how the bot presents itself while working the inbox.
- Platform admin: still owns versions, prompt template, preview, and publish in Setup → Agentes.

## Outcome and proof
Inbox header gear (fail-closed on `chat:configure_agent`; admin by default, others via Setup → Acciones) → Sellium modal → name, tone, cómo habla → Guardar. Role, versions, and prompt stay in Setup. Without the grant: gear hidden. Without a published row: empty state pointing at Setup.

## Approach
Dedicated client fields (name, dropdowns for base tone + warmth/enthusiasm/lists/emoji, free-text “cómo habla”) + apply path. Role, fragment copy, versions, and prompt stay in Setup. No published-version chrome. Grant `chat:configure_agent` is fail-closed (admin bypass on the server). Chat apply must preserve `promptLibrary`.

## Anti-goals
Dump Setup version/publish/prompt into chat. Redesign inbox chrome. Let every `chat:read` operator change the org bot.
