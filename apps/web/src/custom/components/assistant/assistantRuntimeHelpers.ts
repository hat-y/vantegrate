// Pure helpers used by the AssistantRuntimeSettings client component AND by
// unit tests. Dependency-free and total so the test runner can import them
// without pulling the whole client module graph.
//
//   - sortVersionsDesc: stable version-desc, updated-desc tiebreak.
//   - pickInitialSelection: latest draft > latest published > latest row.
//   - buildRepresentativeSession: concrete values used by the preview +
//     chat-test modals so the server render engine resolves every
//     {{session.*}} placeholder to a non-empty string.
//   - createDefaultAssistantConfig: closed-shape seed used when the page
//     needs to render a draft scaffold (e.g. structured fields starting
//     from blank).
//   - isAssistantConfigEqual: structural equality over the closed shape.
//   - isConfigDirty: combined dirty check across templateMarkdown + nested
//     assistantConfig; both must match to clear dirty.
//   - isTemplateTooShort / isTemplateTooLong: backend-required bounds so the
//     UI can block Save without a server roundtrip.
//   - hasEmptyRequiredAssistantFields: any of identity.name / identity.role
//     / communication.regionalStyle / commercial.primaryCta blank — mirrors
//     the backend's Zod `.min(1)` rules.
//   - toClientPersonalityApply: Chat Console save — keep language + CTA,
//     force askNamePolicy to once_if_unknown.
//   - isAssistantDraftSavable: combined client-side save guard (template
//     bounds + required structured fields).

import type {
  AssistantChatSession,
  AssistantConfig,
  AssistantRuntimeConfig,
  BaseStyle,
  EmojiPolicy,
  Formality,
  TraitLevel,
  Verbosity,
} from '@/custom/types/assistantRuntime';
import {
  PERSONALITY_FRAGMENT_MAX,
  RIOPLATENSE_VOICE,
  TEMPLATE_MARKDOWN_MAX,
  TEMPLATE_MARKDOWN_MIN,
} from '@/custom/types/assistantRuntime';

/**
 * Sort version descending. Tiebreaker: most recently updated first. Defensive:
 * backend doesn't promise an order, so we always re-sort before selection.
 */
export function sortVersionsDesc(
  items: readonly AssistantRuntimeConfig[],
): AssistantRuntimeConfig[] {
  return [...items].sort((a, b) => {
    if (b.version !== a.version) return b.version - a.version;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
}

/**
 * Pick the row the operator should see first when they land on the page.
 * Per spec: latest draft, otherwise latest published, otherwise latest row.
 */
export function pickInitialSelection(
  items: readonly AssistantRuntimeConfig[],
): AssistantRuntimeConfig | null {
  if (items.length === 0) return null;
  const sorted = sortVersionsDesc(items);
  const latestDraft = sorted.find((item) => item.status === 'draft');
  if (latestDraft) return latestDraft;
  const latestPublished = sorted.find((item) => item.status === 'published');
  if (latestPublished) return latestPublished;
  return sorted[0]!;
}

/**
 * Representative session values the preview + chat-test modals send so the
 * server-side render engine can resolve every {{session.*}} placeholder with
 * a concrete string. The exact values don't matter for prod — only the
 * structure does.
 *
 * Returns the canonical AssistantChatSession shape so callers don't need to
 * widen the type at the call site.
 */
export function buildRepresentativeSession(): AssistantChatSession {
  return {
    displayName: 'Camila',
    channel: 'web',
    pageType: 'product-detail',
    pageUrl: 'https://example.com/productos/zapatillas-runner',
  };
}

/**
 * Closed-shape seed for a brand new draft. Mirrors the REQ-ARC-006 contract:
 * no model / temperature / top-p fields exist on the operator-facing shape.
 * Used by the form when a draft is bootstrapped from scratch.
 */
export function createDefaultAssistantConfig(): AssistantConfig {
  return {
    identity: { name: '', role: '' },
    communication: {
      language: 'es-AR',
      formality: 'casual',
      regionalStyle: RIOPLATENSE_VOICE,
      verbosity: 'breve',
      technicalLevel: 'intermedio',
      emojiPolicy: 'emojis mínimos',
      baseStyle: 'amigable',
      warmth: 'predeterminado',
      enthusiasm: 'predeterminado',
      listsAndHeadings: 'predeterminado',
      emojiLevel: 'predeterminado',
    },
    conversation: { askNamePolicy: 'once_if_unknown' },
    commercial: { primaryCta: '' },
  };
}

/**
 * Structural equality over the closed AssistantConfig shape. Used to decide
 * whether a structured-field edit is meaningful. Order-independent on object
 * keys but order-preserving on the source so a JSON-stable comparison is
 * unnecessary.
 */
export function isAssistantConfigEqual(
  a: AssistantConfig,
  b: AssistantConfig,
): boolean {
  return (
    a.identity.name === b.identity.name &&
    a.identity.role === b.identity.role &&
    a.communication.language === b.communication.language &&
    a.communication.formality === b.communication.formality &&
    a.communication.regionalStyle === b.communication.regionalStyle &&
    a.communication.verbosity === b.communication.verbosity &&
    a.communication.technicalLevel === b.communication.technicalLevel &&
    a.communication.emojiPolicy === b.communication.emojiPolicy &&
    a.communication.baseStyle === b.communication.baseStyle &&
    a.communication.warmth === b.communication.warmth &&
    a.communication.enthusiasm === b.communication.enthusiasm &&
    a.communication.listsAndHeadings === b.communication.listsAndHeadings &&
    a.communication.emojiLevel === b.communication.emojiLevel &&
    a.conversation.askNamePolicy === b.conversation.askNamePolicy &&
    a.commercial.primaryCta === b.commercial.primaryCta &&
    samePromptLibrary(a.promptLibrary, b.promptLibrary)
  );
}

function samePromptLibrary(
  a: AssistantConfig['promptLibrary'],
  b: AssistantConfig['promptLibrary'],
): boolean {
  if (a === b) return true;
  if (!a && !b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Combined dirty check: true when either the templateMarkdown OR any nested
 * assistantConfig field differs from the persisted row. The operator must
 * save (or discard) to clear dirty; lifecycle actions depend on this.
 */
export function isConfigDirty(
  draft: { templateMarkdown: string; assistantConfig: AssistantConfig },
  baseline: { templateMarkdown: string; assistantConfig: AssistantConfig },
): boolean {
  return (
    draft.templateMarkdown !== baseline.templateMarkdown ||
    !isAssistantConfigEqual(draft.assistantConfig, baseline.assistantConfig)
  );
}

/**
 * Backend min length for the system prompt template. We expose it here so
 * the UI can mirror it without a roundtrip.
 */
export function isTemplateTooShort(template: string): boolean {
  return template.length < TEMPLATE_MARKDOWN_MIN;
}

/**
 * Backend max length for the system prompt template (inclusive). Mirror of
 * TEMPLATE_MARKDOWN_MAX so the UI can block Save past the ceiling.
 */
export function isTemplateTooLong(template: string): boolean {
  return template.length > TEMPLATE_MARKDOWN_MAX;
}

/**
 * Returns true when any backend-required structured field is blank. Mirrors
 * the Zod `.min(1)` rules on identity.name / identity.role /
 * communication.regionalStyle / commercial.primaryCta in bravik-back's
 * assistant-runtime.schema.ts.
 */
export function hasEmptyRequiredAssistantFields(config: AssistantConfig): boolean {
  return (
    config.identity.name.trim().length === 0 ||
    config.identity.role.trim().length === 0 ||
    config.communication.regionalStyle.trim().length === 0 ||
    config.commercial.primaryCta.trim().length === 0
  );
}

function collectPromptFragments(config: AssistantConfig): string[] {
  const library = config.promptLibrary;
  if (!library) return [];
  const fragments: string[] = [];
  if (library.baseStyles) {
    fragments.push(...Object.values(library.baseStyles).filter((value) => typeof value === 'string'));
  }
  for (const group of [library.warmth, library.enthusiasm, library.listsAndHeadings, library.emoji]) {
    if (!group) continue;
    if (typeof group.más === 'string') fragments.push(group.más);
    if (typeof group.menos === 'string') fragments.push(group.menos);
  }
  return fragments;
}

/** True when a persisted promptLibrary override would fail backend Zod. */
export function hasInvalidPromptLibrary(config: AssistantConfig): boolean {
  return collectPromptFragments(config).some(
    (fragment) => fragment.trim().length === 0 || fragment.length > PERSONALITY_FRAGMENT_MAX,
  );
}

/**
 * Chat Console personality apply: the client sheet only edits voice.
 * Role, language and CTA stay as published; ask-name is always once_if_unknown.
 */
export function toClientPersonalityApply(
  draft: AssistantConfig,
  baseline: AssistantConfig,
): AssistantConfig {
  const next = withPersonalityDials({
    identity: {
      name: draft.identity.name,
      role: baseline.identity.role,
    },
    communication: {
      ...draft.communication,
      language: baseline.communication.language,
    },
    conversation: { askNamePolicy: 'once_if_unknown' },
    commercial: baseline.commercial,
  });
  if (!baseline.promptLibrary) return next;
  return { ...next, promptLibrary: baseline.promptLibrary };
}

const FORMALITY_TO_BASE: Record<Formality, BaseStyle> = {
  técnico: 'eficiente',
  profesional: 'profesional',
  casual: 'amigable',
  'cercano-profesional': 'franco',
};

const VERBOSITY_TO_LISTS: Record<Verbosity, TraitLevel> = {
  'muy breve': 'menos',
  breve: 'predeterminado',
  explicativa: 'más',
};

const EMOJI_TO_LEVEL: Record<EmojiPolicy, TraitLevel> = {
  'sin emojis': 'menos',
  'emojis mínimos': 'predeterminado',
  'emojis moderados': 'más',
};

const BASE_TO_FORMALITY: Record<BaseStyle, Formality> = {
  eficiente: 'profesional',
  profesional: 'profesional',
  amigable: 'casual',
  franco: 'cercano-profesional',
  extravagante: 'casual',
  cínico: 'casual',
};

const LISTS_TO_VERBOSITY: Record<TraitLevel, Verbosity> = {
  más: 'explicativa',
  predeterminado: 'breve',
  menos: 'muy breve',
};

const LEVEL_TO_EMOJI: Record<TraitLevel, EmojiPolicy> = {
  más: 'emojis moderados',
  predeterminado: 'emojis mínimos',
  menos: 'sin emojis',
};

/**
 * Fill ChatGPT-style dials from legacy formality/verbosity/emoji when missing,
 * then keep those legacy fields in sync so old templates still resolve.
 */
export function withPersonalityDials(config: AssistantConfig): AssistantConfig {
  const comm = config.communication;
  const baseStyle = comm.baseStyle ?? FORMALITY_TO_BASE[comm.formality];
  const warmth = comm.warmth ?? 'predeterminado';
  const enthusiasm = comm.enthusiasm ?? 'predeterminado';
  const listsAndHeadings =
    comm.listsAndHeadings ?? VERBOSITY_TO_LISTS[comm.verbosity];
  const emojiLevel = comm.emojiLevel ?? EMOJI_TO_LEVEL[comm.emojiPolicy];
  return {
    ...config,
    communication: {
      ...comm,
      baseStyle,
      warmth,
      enthusiasm,
      listsAndHeadings,
      emojiLevel,
      formality: BASE_TO_FORMALITY[baseStyle],
      verbosity: LISTS_TO_VERBOSITY[listsAndHeadings],
      emojiPolicy: LEVEL_TO_EMOJI[emojiLevel],
    },
  };
}

/**
 * Combined client-side save guard: true when the draft is dirty AND every
 * backend-required field (template bounds + structured fields) is satisfied.
 * Used to enable/disable the Save button.
 */
export function isAssistantDraftSavable(
  draft: { templateMarkdown: string; assistantConfig: AssistantConfig },
  baseline: { templateMarkdown: string; assistantConfig: AssistantConfig },
): boolean {
  if (!isConfigDirty(draft, baseline)) return false;
  if (isTemplateTooShort(draft.templateMarkdown)) return false;
  if (isTemplateTooLong(draft.templateMarkdown)) return false;
  if (hasEmptyRequiredAssistantFields(draft.assistantConfig)) return false;
  if (hasInvalidPromptLibrary(draft.assistantConfig)) return false;
  return true;
}
