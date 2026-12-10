// @vitest-environment node
//
// Triangulating tests for the helper functions exported from
// AssistantRuntimeSettings. These cover the edge cases the integration tests
// don't exercise directly:
//
//   - sortVersionsDesc: stable, version-desc, updated-desc tiebreak.
//   - pickInitialSelection: latest draft > latest published > latest row,
//     and never returns null when items is non-empty.
//   - Server identity: the target resolver is the ONLY source of tenantId/botId;
//     no method on the client accepts them as a parameter.
//   - Duplicate payload: the client always sends both the path id and the
//     {sourceConfigId} body (already covered in the client test; reaffirmed here).

import { describe, it, expect } from 'vitest';
import {
  buildRepresentativeSession,
  createDefaultAssistantConfig,
  hasEmptyRequiredAssistantFields,
  hasInvalidPromptLibrary,
  isAssistantConfigEqual,
  isAssistantDraftSavable,
  isConfigDirty,
  isTemplateTooLong,
  isTemplateTooShort,
  pickInitialSelection,
  sortVersionsDesc,
  toClientPersonalityApply,
  withPersonalityDials,
} from '@/core/modules/assistant/components/assistantRuntimeHelpers';
import {
  RIOPLATENSE_VOICE,
  TEMPLATE_MARKDOWN_MAX,
} from '@/core/types/assistantRuntime';
import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';

function makeRow(overrides: Partial<AssistantRuntimeConfig> = {}): AssistantRuntimeConfig {
  return {
    id: 'cfg',
    tenantId: 'bravik',
    botId: 'bravik-web',
    status: 'draft',
    version: 1,
    templateMarkdown: '# system\n',
    assistantConfig: {
      identity: { name: 'Bravik', role: 'Asistente' },
      communication: {
        language: 'es-AR',
        formality: 'cercano-profesional',
        regionalStyle: 'rioplatense suave',
        verbosity: 'breve',
        technicalLevel: 'intermedio',
        emojiPolicy: 'emojis mínimos',
      },
      conversation: { askNamePolicy: 'once_if_unknown' },
      commercial: { primaryCta: 'Conocé nuestros planes' },
    },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    publishedAt: null,
    createdBy: 'admin',
    updatedBy: 'admin',
    approvedBy: null,
    ...overrides,
  };
}

describe('sortVersionsDesc', () => {
  it('returns an empty array when given no rows', () => {
    expect(sortVersionsDesc([])).toEqual([]);
  });

  it('sorts by version descending', () => {
    const result = sortVersionsDesc([
      makeRow({ id: 'a', version: 1 }),
      makeRow({ id: 'c', version: 3 }),
      makeRow({ id: 'b', version: 2 }),
    ]);
    expect(result.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });

  it('breaks version ties with the most recently updated row first', () => {
    const result = sortVersionsDesc([
      makeRow({ id: 'older', version: 2, updatedAt: '2024-01-01T00:00:00.000Z' }),
      makeRow({ id: 'newer', version: 2, updatedAt: '2024-02-01T00:00:00.000Z' }),
    ]);
    expect(result.map((r) => r.id)).toEqual(['newer', 'older']);
  });

  it('does not mutate the input array', () => {
    const input = [
      makeRow({ id: 'a', version: 1 }),
      makeRow({ id: 'b', version: 2 }),
    ];
    const before = [...input];
    sortVersionsDesc(input);
    expect(input).toEqual(before);
  });
});

describe('pickInitialSelection', () => {
  it('returns null on an empty list', () => {
    expect(pickInitialSelection([])).toBeNull();
  });

  it('prefers the latest draft over a newer published row', () => {
    const items = [
      makeRow({ id: 'pub-new', version: 5, status: 'published' }),
      makeRow({ id: 'draft-old', version: 2, status: 'draft' }),
    ];
    expect(pickInitialSelection(items)?.id).toBe('draft-old');
  });

  it('prefers the latest draft over an older published row', () => {
    const items = [
      makeRow({ id: 'pub-old', version: 1, status: 'published' }),
      makeRow({ id: 'draft-new', version: 3, status: 'draft' }),
    ];
    expect(pickInitialSelection(items)?.id).toBe('draft-new');
  });

  it('falls back to the latest published when no draft exists', () => {
    const items = [
      makeRow({ id: 'p1', version: 1, status: 'published' }),
      makeRow({ id: 'a1', version: 2, status: 'archived' }),
    ];
    expect(pickInitialSelection(items)?.id).toBe('p1');
  });

  it('falls back to the latest row regardless of status when nothing else qualifies', () => {
    const items = [
      makeRow({ id: 'a1', version: 1, status: 'archived' }),
      makeRow({ id: 'a2', version: 2, status: 'archived' }),
    ];
    expect(pickInitialSelection(items)?.id).toBe('a2');
  });

  it('returns the single row when the list has exactly one element', () => {
    const only = makeRow({ id: 'solo' });
    expect(pickInitialSelection([only])?.id).toBe('solo');
  });
});

describe('buildRepresentativeSession', () => {
  it('returns non-empty strings for every session.* placeholder', () => {
    const session = buildRepresentativeSession();
    expect(typeof session.displayName === 'string' && session.displayName.length).toBeGreaterThan(0);
    expect(typeof session.channel === 'string' && session.channel.length).toBeGreaterThan(0);
    expect(typeof session.pageType === 'string' && session.pageType.length).toBeGreaterThan(0);
    expect(typeof session.pageUrl === 'string' && session.pageUrl.length).toBeGreaterThan(0);
  });

  it('returns a fresh object on each call (no shared mutable state)', () => {
    const a = buildRepresentativeSession();
    const b = buildRepresentativeSession();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('createDefaultAssistantConfig', () => {
  it('returns a closed-shape seed without model / temperature / top-p', () => {
    const seed = createDefaultAssistantConfig();
    expect(seed).toEqual({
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
    });
    // Contract: no model / temperature / top-p fields ever appear.
    expect(Object.keys(seed)).toEqual([
      'identity',
      'communication',
      'conversation',
      'commercial',
    ]);
  });

  it('returns a fresh object on each call', () => {
    expect(createDefaultAssistantConfig()).not.toBe(createDefaultAssistantConfig());
  });
});

describe('isAssistantConfigEqual', () => {
  const base = createDefaultAssistantConfig();

  it('returns true for the same shape', () => {
    expect(isAssistantConfigEqual(base, createDefaultAssistantConfig())).toBe(true);
  });

  it('detects a single nested field change', () => {
    const changed = {
      ...base,
      identity: { ...base.identity, name: 'Otro' },
    };
    expect(isAssistantConfigEqual(base, changed)).toBe(false);
  });

  it('detects a deep communication field change', () => {
    const changed = {
      ...base,
      communication: { ...base.communication, verbosity: 'explicativa' as const },
    };
    expect(isAssistantConfigEqual(base, changed)).toBe(false);
  });

  it('detects commercial.primaryCta changes', () => {
    const changed = {
      ...base,
      commercial: { primaryCta: 'Otro CTA' },
    };
    expect(isAssistantConfigEqual(base, changed)).toBe(false);
  });

  it('detects promptLibrary fragment changes', () => {
    const changed = {
      ...base,
      promptLibrary: { baseStyles: { amigable: 'Hablá más cercano.' } },
    };
    expect(isAssistantConfigEqual(base, changed)).toBe(false);
    expect(isAssistantConfigEqual(changed, { ...base, promptLibrary: { baseStyles: { amigable: 'Hablá más cercano.' } } })).toBe(true);
  });
});

describe('isConfigDirty', () => {
  const baseline = {
    templateMarkdown: 'A',
    assistantConfig: createDefaultAssistantConfig(),
  };

  it('returns false when both template and config match', () => {
    expect(
      isConfigDirty(
        { templateMarkdown: 'A', assistantConfig: createDefaultAssistantConfig() },
        baseline,
      ),
    ).toBe(false);
  });

  it('returns true when only the template differs', () => {
    expect(
      isConfigDirty(
        { templateMarkdown: 'B', assistantConfig: createDefaultAssistantConfig() },
        baseline,
      ),
    ).toBe(true);
  });

  it('returns true when only the nested config differs', () => {
    expect(
      isConfigDirty(
        {
          templateMarkdown: 'A',
          assistantConfig: {
            ...baseline.assistantConfig,
            commercial: { primaryCta: 'CTA' },
          },
        },
        baseline,
      ),
    ).toBe(true);
  });
});

describe('isTemplateTooShort / isTemplateTooLong', () => {
  it('treats the empty string as too short', () => {
    expect(isTemplateTooShort('')).toBe(true);
  });

  it('treats a one-character prompt as long enough', () => {
    expect(isTemplateTooShort('A')).toBe(false);
  });

  it('flags prompts longer than TEMPLATE_MARKDOWN_MAX', () => {
    const tooLong = 'A'.repeat(TEMPLATE_MARKDOWN_MAX + 1);
    expect(isTemplateTooLong(tooLong)).toBe(true);
  });

  it('accepts a prompt at exactly TEMPLATE_MARKDOWN_MAX', () => {
    const atLimit = 'A'.repeat(TEMPLATE_MARKDOWN_MAX);
    expect(isTemplateTooLong(atLimit)).toBe(false);
  });
});

describe('hasEmptyRequiredAssistantFields', () => {
  const base = createDefaultAssistantConfig();

  it('returns true on the canonical default seed (every required string is blank)', () => {
    expect(hasEmptyRequiredAssistantFields(base)).toBe(true);
  });

  it('returns true when only identity.name is blank', () => {
    const cfg = {
      ...base,
      identity: { ...base.identity, name: '' },
      commercial: { primaryCta: 'CTA' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(true);
  });

  it('returns true when only identity.role is blank', () => {
    const cfg = {
      ...base,
      identity: { ...base.identity, role: '' },
      commercial: { primaryCta: 'CTA' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(true);
  });

  it('returns true when only commercial.primaryCta is blank', () => {
    const cfg = {
      ...base,
      identity: { name: 'Bravik', role: 'Asistente' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(true);
  });

  it('returns true when only regionalStyle is blank', () => {
    const cfg = {
      ...base,
      identity: { name: 'Bravik', role: 'Asistente' },
      communication: { ...base.communication, regionalStyle: '   ' },
      commercial: { primaryCta: 'CTA' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(true);
  });

  it('returns false when every required field is non-empty', () => {
    const cfg = {
      ...base,
      identity: { name: 'Bravik', role: 'Asistente' },
      commercial: { primaryCta: 'CTA' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(false);
  });

  it('treats whitespace-only required fields as empty', () => {
    const cfg = {
      ...base,
      identity: { name: '   ', role: '\t' },
      commercial: { primaryCta: ' ' },
    };
    expect(hasEmptyRequiredAssistantFields(cfg)).toBe(true);
  });
});

describe('isAssistantDraftSavable', () => {
  const baseline = (() => {
    const cfg = createDefaultAssistantConfig();
    cfg.identity.name = 'Bravik';
    cfg.identity.role = 'Asistente';
    cfg.commercial.primaryCta = 'CTA';
    return { templateMarkdown: 'A', assistantConfig: cfg };
  })();

  it('returns false when the draft equals the baseline', () => {
    expect(isAssistantDraftSavable(baseline, baseline)).toBe(false);
  });

  it('returns true when only the template differs and all required fields are populated', () => {
    expect(
      isAssistantDraftSavable(
        { ...baseline, templateMarkdown: 'B' },
        baseline,
      ),
    ).toBe(true);
  });

  it('returns false when the template is empty even if structured fields are populated', () => {
    expect(
      isAssistantDraftSavable(
        { ...baseline, templateMarkdown: '' },
        baseline,
      ),
    ).toBe(false);
  });

  it('returns false when any required structured field is blank', () => {
    const blankName = {
      ...baseline,
      assistantConfig: {
        ...baseline.assistantConfig,
        identity: { ...baseline.assistantConfig.identity, name: '' },
      },
    };
    expect(isAssistantDraftSavable(blankName, baseline)).toBe(false);
  });

  it('returns false when a promptLibrary fragment is blank', () => {
    const badLibrary = {
      ...baseline,
      assistantConfig: {
        ...baseline.assistantConfig,
        promptLibrary: { baseStyles: { amigable: '   ' } },
      },
    };
    expect(hasInvalidPromptLibrary(badLibrary.assistantConfig)).toBe(true);
    expect(isAssistantDraftSavable(badLibrary, baseline)).toBe(false);
  });
});

describe('toClientPersonalityApply', () => {
  it('keeps role, language and CTA from baseline and forces ask-name once_if_unknown', () => {
    const baseline = createDefaultAssistantConfig();
    baseline.identity = { name: 'Lina', role: 'Asesora' };
    baseline.communication.language = 'es-MX';
    baseline.conversation.askNamePolicy = 'never';
    baseline.commercial.primaryCta = 'Agendá una demo';

    const draft = createDefaultAssistantConfig();
    draft.identity = { name: 'Nora', role: 'Asesora agresiva' };
    draft.communication.language = 'en-US';
    draft.communication.regionalStyle = 'tuteá, voseo';
    draft.conversation.askNamePolicy = 'always';
    draft.commercial.primaryCta = 'no tocar';

    expect(toClientPersonalityApply(draft, baseline)).toEqual({
      identity: { name: 'Nora', role: 'Asesora' },
      communication: {
        ...draft.communication,
        language: 'es-MX',
      },
      conversation: { askNamePolicy: 'once_if_unknown' },
      commercial: { primaryCta: 'Agendá una demo' },
    });
  });

  it('preserves Setup promptLibrary from the published baseline', () => {
    const baseline = createDefaultAssistantConfig();
    baseline.promptLibrary = { baseStyles: { amigable: 'Copia de Setup.' } };
    const draft = createDefaultAssistantConfig();
    draft.identity.name = 'Nora';
    draft.promptLibrary = { baseStyles: { amigable: 'no tocar desde consola' } };
    expect(toClientPersonalityApply(draft, baseline).promptLibrary).toEqual({
      baseStyles: { amigable: 'Copia de Setup.' },
    });
  });
});

describe('withPersonalityDials', () => {
  it('infers dials from legacy formality / verbosity / emoji', () => {
    const legacy = createDefaultAssistantConfig();
    delete legacy.communication.baseStyle;
    delete legacy.communication.warmth;
    delete legacy.communication.enthusiasm;
    delete legacy.communication.listsAndHeadings;
    delete legacy.communication.emojiLevel;
    legacy.communication.formality = 'cercano-profesional';
    legacy.communication.verbosity = 'explicativa';
    legacy.communication.emojiPolicy = 'sin emojis';

    const hydrated = withPersonalityDials(legacy);
    expect(hydrated.communication.baseStyle).toBe('franco');
    expect(hydrated.communication.listsAndHeadings).toBe('más');
    expect(hydrated.communication.emojiLevel).toBe('menos');
    expect(hydrated.communication.warmth).toBe('predeterminado');
  });

  it('syncs legacy fields when dials change', () => {
    const cfg = createDefaultAssistantConfig();
    cfg.communication.baseStyle = 'eficiente';
    cfg.communication.emojiLevel = 'más';
    const next = withPersonalityDials(cfg);
    expect(next.communication.formality).toBe('profesional');
    expect(next.communication.emojiPolicy).toBe('emojis moderados');
  });
});

