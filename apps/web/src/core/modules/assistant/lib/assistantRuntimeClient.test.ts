// @vitest-environment node
//
// Tests for `assistantRuntimeClient.ts` — the server-only client built on top
// of `backServerFetch`. Each method must:
//   1. Hit the canonical backend path under `/api/assistant-runtime-configs/...`.
//   2. Send both the duplicate path id AND a `{ sourceConfigId }` body for
//      duplicate (per the backend schema).
//   3. Decode the backend's `{ statusCode, error, message, code, issues }`
//      envelope into `AssistantRuntimeError` on non-2xx so the action layer
//      can surface a typed result.
//   4. Never accept tenantId / botId from outside the target resolver —
//      `listConfigs` reads them from the resolved target, callers cannot
//      override.

import { BackendError } from '@/core/lib/errors/userError';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  AssistantRuntimeError,
  type AssistantRuntimeConfig,
} from '@/core/types/assistantRuntime';

vi.mock('@/core/lib/backServerFetch', () => ({
  // assistant-runtime stays at /api/assistant-runtime-configs in Rust (outside /api/v1).
  backServerFetchLegacy: vi.fn(),
}));

vi.mock('@/core/modules/assistant/lib/assistantRuntimeTarget', () => ({
  resolveAssistantRuntimeTarget: () => ({ tenantId: 'bravik', botId: 'bravik-web' }),
}));

import { backServerFetchLegacy } from '@/core/lib/backServerFetch';
import {
  listAssistantRuntimeConfigs,
  getAssistantRuntimeConfig,
  patchAssistantRuntimeConfig,
  previewAssistantRuntimeConfig,
  chatTestAssistantRuntimeConfig,
  publishAssistantRuntimeConfig,
  archiveAssistantRuntimeConfig,
  duplicateAssistantRuntimeConfig,
  getChatAssistant,
  updateChatAssistant,
} from './assistantRuntimeClient';
import { loadChatAssistant } from './loadChatAssistant';

const mockedFetch = vi.mocked(backServerFetchLegacy);

function makeConfig(overrides: Partial<AssistantRuntimeConfig> = {}): AssistantRuntimeConfig {
  return {
    id: 'cfg-1',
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
    createdBy: 'user-1',
    updatedBy: 'user-1',
    approvedBy: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listAssistantRuntimeConfigs', () => {
  it('hits GET /api/assistant-runtime-configs?tenantId=&botId=', async () => {
    mockedFetch.mockResolvedValueOnce({ items: [], count: 0 });

    await listAssistantRuntimeConfigs();

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs?tenantId=bravik&botId=bravik-web');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('returns the envelope', async () => {
    const envelope = { items: [makeConfig()], count: 1 };
    mockedFetch.mockResolvedValueOnce(envelope);

    const result = await listAssistantRuntimeConfigs();
    expect(result).toEqual(envelope);
  });
});

describe('getAssistantRuntimeConfig', () => {
  it('hits GET /api/assistant-runtime-configs/:id', async () => {
    const row = makeConfig({ id: 'cfg-42' });
    mockedFetch.mockResolvedValueOnce(row);

    const result = await getAssistantRuntimeConfig('cfg-42');
    expect(result).toEqual(row);
    expect(mockedFetch.mock.calls[0]?.[0]).toBe('/assistant-runtime-configs/cfg-42');
  });
});

describe('patchAssistantRuntimeConfig', () => {
  it('hits PATCH /api/assistant-runtime-configs/:id with full payload', async () => {
    const updated = makeConfig({ version: 2 });
    mockedFetch.mockResolvedValueOnce(updated);

    const result = await patchAssistantRuntimeConfig({
      id: 'cfg-1',
      templateMarkdown: '# new prompt',
      assistantConfig: updated.assistantConfig,
    });

    expect(result).toEqual(updated);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(init?.body as string)).toEqual({
      templateMarkdown: '# new prompt',
      assistantConfig: updated.assistantConfig,
    });
  });
});

describe('previewAssistantRuntimeConfig', () => {
  it('hits POST /api/assistant-runtime-configs/:id/preview with session payload', async () => {
    const preview = {
      renderedPrompt: 'rendered text',
      unrenderedPlaceholders: [],
      charCount: 12,
      versionOfTemplate: 1,
    };
    mockedFetch.mockResolvedValueOnce(preview);

    const result = await previewAssistantRuntimeConfig({
      id: 'cfg-1',
      session: { displayName: 'Camila', channel: 'web' },
    });

    expect(result).toEqual(preview);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1/preview');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      session: { displayName: 'Camila', channel: 'web' },
    });
  });

  it('sends an empty session object when session is omitted', async () => {
    mockedFetch.mockResolvedValueOnce({
      renderedPrompt: '',
      unrenderedPlaceholders: [],
      charCount: 0,
      versionOfTemplate: 1,
    });

    await previewAssistantRuntimeConfig({ id: 'cfg-1' });

    const [, init] = mockedFetch.mock.calls[0]!;
    expect(JSON.parse(init?.body as string)).toEqual({ session: {} });
  });
});

describe('chatTestAssistantRuntimeConfig', () => {
  it('hits POST /api/assistant-runtime-configs/:id/chat-test with session and message', async () => {
    const response = {
      responseText: 'Hola',
      messages: [],
      model: 'openrouter/auto',
      renderedSystemPrompt: 'sys',
    };
    mockedFetch.mockResolvedValueOnce(response);

    const result = await chatTestAssistantRuntimeConfig({
      id: 'cfg-1',
      session: { displayName: 'Camila' },
      message: 'Hola',
    });

    expect(result).toEqual(response);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1/chat-test');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      session: { displayName: 'Camila' },
      message: 'Hola',
    });
  });
});

describe('publishAssistantRuntimeConfig', () => {
  it('hits POST /api/assistant-runtime-configs/:id/publish', async () => {
    const published = {
      configId: 'cfg-1',
      previousPublishedId: null,
      status: 'published' as const,
    };
    mockedFetch.mockResolvedValueOnce(published);

    const result = await publishAssistantRuntimeConfig('cfg-1');
    expect(result).toEqual(published);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1/publish');
    expect(init?.method).toBe('POST');
  });
});

describe('archiveAssistantRuntimeConfig', () => {
  it('hits POST /api/assistant-runtime-configs/:id/archive', async () => {
    const archived = makeConfig({ status: 'archived' });
    mockedFetch.mockResolvedValueOnce(archived);

    const result = await archiveAssistantRuntimeConfig('cfg-1');
    expect(result).toEqual(archived);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1/archive');
    expect(init?.method).toBe('POST');
  });
});

describe('duplicateAssistantRuntimeConfig', () => {
  it('hits POST /api/assistant-runtime-configs/:id/duplicate with {sourceConfigId} body', async () => {
    const duplicated = makeConfig({ id: 'cfg-2', status: 'draft', version: 1 });
    mockedFetch.mockResolvedValueOnce(duplicated);

    const result = await duplicateAssistantRuntimeConfig('cfg-1');
    expect(result).toEqual(duplicated);
    const [path, init] = mockedFetch.mock.calls[0]!;
    expect(path).toBe('/assistant-runtime-configs/cfg-1/duplicate');
    expect(init?.method).toBe('POST');
    // Per spec: backend expects { sourceConfigId } even though :id carries it.
    expect(JSON.parse(init?.body as string)).toEqual({ sourceConfigId: 'cfg-1' });
  });
});

describe('error decoding', () => {
  it('decodes a backend error envelope into AssistantRuntimeError', async () => {
    const envelope = {
      statusCode: 409,
      error: 'Conflict',
      message: 'Only drafts can be edited; duplicate the row first',
      code: 'CONFIG_NOT_EDITABLE',
    };
    mockedFetch.mockRejectedValueOnce(
      new BackendError(409, envelope),
    );

    await expect(
      patchAssistantRuntimeConfig({
        id: 'cfg-1',
        templateMarkdown: 'x',
        assistantConfig: makeConfig().assistantConfig,
      }),
    ).rejects.toBeInstanceOf(AssistantRuntimeError);
  });

  it('decodes validation errors with issues', async () => {
    const envelope = {
      statusCode: 400,
      error: 'Validation',
      message: 'Template references placeholders outside the whitelist: foo',
      code: 'VALIDATION_ERROR',
      issues: [{ path: 'templateMarkdown', message: 'unknown placeholder foo' }],
    };
    mockedFetch.mockRejectedValueOnce(
      new BackendError(400, envelope),
    );

    try {
      await patchAssistantRuntimeConfig({
        id: 'cfg-1',
        templateMarkdown: 'foo',
        assistantConfig: makeConfig().assistantConfig,
      });
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AssistantRuntimeError);
      const e = err as AssistantRuntimeError;
      expect(e.code).toBe('VALIDATION_ERROR');
      expect(e.statusCode).toBe(400);
      expect(e.issues).toEqual([{ path: 'templateMarkdown', message: 'unknown placeholder foo' }]);
    }
  });

  it('re-throws the underlying error when there is no problem body', async () => {
    mockedFetch.mockRejectedValueOnce(new BackendError(500));

    await expect(
      patchAssistantRuntimeConfig({
        id: 'cfg-1',
        templateMarkdown: 'x',
        assistantConfig: makeConfig().assistantConfig,
      }),
    ).rejects.toBeInstanceOf(BackendError);
  });
});

describe('who the assistant is in the company', () => {
  const value = { people: [], bots: [] };

  it('reads and saves it on its own path, without a bot of the deployment', async () => {
    mockedFetch.mockResolvedValue(value);

    await getChatAssistant();
    await updateChatAssistant({ userId: 'u-1' });

    expect(mockedFetch.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
      ['/assistant-runtime-configs/chat-assistant', undefined, undefined],
      ['/assistant-runtime-configs/chat-assistant', 'PUT', '{"userId":"u-1"}'],
    ]);
  });

  it.each([
    [() => Promise.resolve(value), { kind: 'ready', value }],
    [() => Promise.reject(new BackendError(403)), { kind: 'forbidden' }],
    [() => Promise.reject(new BackendError(502)), { kind: 'error' }],
  ])('tells the screen what it could load', async (answer, state) => {
    mockedFetch.mockImplementationOnce(answer as never);

    await expect(loadChatAssistant()).resolves.toEqual(state);
  });
});
