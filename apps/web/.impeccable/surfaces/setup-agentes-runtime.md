---
version: 1
slug: "setup-agentes-runtime"
primary_target: "setup/agentes"
related_targets: ["src/custom/components/assistant/AssistantDetailPanel.tsx","src/custom/components/assistant/PersonalityPromptLibraryEditor.tsx","src/custom/components/assistant/AssistantPreviewModal.tsx","src/custom/components/assistant/AssistantRuntimeSettings.tsx"]
---

# Setup Agentes — assistant runtime

## Scope and mode
Operate. Platform operators edit identity, dials, personality fragment copy, and the template, then preview the assembled system prompt and publish.

## Audience and job
Vantegrate / platform admin. Client operators stay on Chat Console dials only.

## Outcome and proof
Vista previa shows template + `# Personalidad` + reglas innegociables. Textos de los estilos edits fragment copy without a deploy. Dials stay the product UI; copy is the prompt library.

## Approach
Incumbent Setup panel. Fragment editor below structured fields, collapsed `<details>`. No new visual world.

## Anti-goals
Expose fragment editor on Chat Console. Redesign Agentes chrome.
