// @vitest-environment node
//
// Tests for `assistantRuntimeActions.ts` — server actions that wrap the
// assistant-runtime client.
//
// Contract:
//   - Every action re-validates the admin session before touching the client
//     (defense in depth: the BFF also enforces require-admin on the backend).
//   - Actions never accept tenantId or botId from the caller — those are
//     resolved server-side from env vars. Inputs are limited to id + payload.
//   - Each action returns `ActionResult<T>` (discriminated by `ok`).
//   - Mutations call `revalidatePath('/setup/agentes/general')` after success
//     so the next render sees the fresh row.
//   - `revalidatePath` is mocked at the module boundary; we assert it is
//     called for mutating actions and NOT for read actions.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

// ---------------------------------------------------------------------------
// Mocks — placed at the top so they're hoisted before imports.
// ---------------------------------------------------------------------------

// Session: present + admin.
const verifyTokenMock = vi.fn();
vi.mock('@/core/auth/jwt', () => ({
  verifyToken: (...args: unknown[]) => verifyTokenMock(...args),
  hasAdminClaims: (claims: { role?: string } | null | undefined): boolean =>
    !!claims && claims.role === 'admin',
}));

const cookiesMock = vi.fn();
vi.mock('next/headers', () => ({
  cookies: (...args: unknown[]) => cookiesMock(...args),
}));

const revalidatePathMock = vi.fn();
vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => revalidatePathMock(...args),
}));

// Client module is mocked wholesale; tests assert on inputs.
const listAssistantRuntimeConfigs = vi.fn();
const patchAssistantRuntimeConfig = vi.fn();
const previewAssistantRuntimeConfig = vi.fn();
const chatTestAssistantRuntimeConfig = vi.fn();
const publishAssistantRuntimeConfig = vi.fn();
const archiveAssistantRuntimeConfig = vi.fn();
const duplicateAssistantRuntimeConfig = vi.fn();

vi.mock('@/core/modules/assistant/lib/assistantRuntimeClient', () => ({
  listAssistantRuntimeConfigs: (...args: unknown[]) => listAssistantRuntimeConfigs(...args),
  patchAssistantRuntimeConfig: (...args: unknown[]) => patchAssistantRuntimeConfig(...args),
  previewAssistantRuntimeConfig: (...args: unknown[]) => previewAssistantRuntimeConfig(...args),
  chatTestAssistantRuntimeConfig: (...args: unknown[]) => chatTestAssistantRuntimeConfig(...args),
  publishAssistantRuntimeConfig: (...args: unknown[]) => publishAssistantRuntimeConfig(...args),
  archiveAssistantRuntimeConfig: (...args: unknown[]) => archiveAssistantRuntimeConfig(...args),
  duplicateAssistantRuntimeConfig: (...args: unknown[]) => duplicateAssistantRuntimeConfig(...args),
}));

const {
  listAssistantRuntimeConfigsAction,
  patchAssistantRuntimeConfigAction,
  previewAssistantRuntimeConfigAction,
  chatTestAssistantRuntimeConfigAction,
  publishAssistantRuntimeConfigAction,
  archiveAssistantRuntimeConfigAction,
  duplicateAssistantRuntimeConfigAction,
} = await import('./assistantRuntimeActions');

import { AssistantRuntimeError } from '@/core/types/assistantRuntime';

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------

function mockSessionPresent(admin: boolean): void {
  cookiesMock.mockResolvedValue({
    get: vi.fn().mockReturnValue({ value: 'session-token' }),
  });
  verifyTokenMock.mockReturnValue({
    username: 'admin',
    role: admin ? 'admin' : 'user',
    displayName: 'Admin',
    profile: admin ? 'admin' : 'user',
  });
}

function mockSessionMissing(): void {
  cookiesMock.mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined),
  });
}

function mockSessionInvalid(): void {
  cookiesMock.mockResolvedValue({
    get: vi.fn().mockReturnValue({ value: 'stale-token' }),
  });
  verifyTokenMock.mockReturnValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('session guards', () => {
  it('routes admin gating through the canonical hasAdminClaims helper', async () => {
    mockSessionPresent(true);
    listAssistantRuntimeConfigs.mockResolvedValueOnce({ items: [], count: 0 });
    await listAssistantRuntimeConfigsAction();
    // We can't directly observe hasAdminClaims (the impl is module-internal),
    // but we can prove the contract: a non-admin role (role === 'user') is
    // rejected with FORBIDDEN, which only happens when hasAdminClaims returns
    // false. The same mockSessionPresent(false) case below proves the gate.
    mockSessionPresent(false);
    const result = await listAssistantRuntimeConfigsAction();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
  });

  it('returns {ok:false, code:UNAUTHORIZED} when no cookie is present', async () => {
    mockSessionMissing();
    const result = await listAssistantRuntimeConfigsAction();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNAUTHORIZED');
    }
    expect(listAssistantRuntimeConfigs).not.toHaveBeenCalled();
  });

  it('returns {ok:false, code:UNAUTHORIZED} when JWT decode fails', async () => {
    mockSessionInvalid();
    const result = await listAssistantRuntimeConfigsAction();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNAUTHORIZED');
    }
    expect(listAssistantRuntimeConfigs).not.toHaveBeenCalled();
  });

  it('returns {ok:false, code:FORBIDDEN} when the role is not admin', async () => {
    mockSessionPresent(false);
    const result = await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
      templateMarkdown: 'x',
      assistantConfig: {} as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('FORBIDDEN');
    }
    expect(patchAssistantRuntimeConfig).not.toHaveBeenCalled();
  });
});

describe('listAssistantRuntimeConfigsAction', () => {
  it('returns the list envelope on success', async () => {
    mockSessionPresent(true);
    const envelope = { items: [], count: 0 };
    listAssistantRuntimeConfigs.mockResolvedValueOnce(envelope);

    const result = await listAssistantRuntimeConfigsAction();
    expect(result).toEqual({ ok: true, value: envelope });
  });

  it('decodes a backend AssistantRuntimeError', async () => {
    mockSessionPresent(true);
    listAssistantRuntimeConfigs.mockRejectedValueOnce(
      new AssistantRuntimeError(502, 'BACKEND_UNAVAILABLE', 'down'),
    );
    const result = await listAssistantRuntimeConfigsAction();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('BACKEND_UNAVAILABLE');
      expect(result.error).toBe('Acción no completada.');
    }
  });

  it('falls back to INTERNAL_ERROR on unexpected throws', async () => {
    mockSessionPresent(true);
    listAssistantRuntimeConfigs.mockRejectedValueOnce(new Error('boom'));
    const result = await listAssistantRuntimeConfigsAction();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INTERNAL_ERROR');
      expect(result.error).toBe('Acción no completada.');
    }
  });

  it('does NOT call revalidatePath (read action)', async () => {
    mockSessionPresent(true);
    listAssistantRuntimeConfigs.mockResolvedValueOnce({ items: [], count: 0 });
    await listAssistantRuntimeConfigsAction();
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
});

describe('patchAssistantRuntimeConfigAction', () => {
  it('passes id + payload through, returns the updated config on success', async () => {
    mockSessionPresent(true);
    const updated = { id: 'cfg-1' };
    patchAssistantRuntimeConfig.mockResolvedValueOnce(updated);
    const result = await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
      templateMarkdown: 'x',
      assistantConfig: {} as never,
    });
    expect(result).toEqual({ ok: true, value: updated });
    expect(patchAssistantRuntimeConfig).toHaveBeenCalledWith({
      id: 'cfg-1',
      templateMarkdown: 'x',
      assistantConfig: {},
    });
  });

  it('calls revalidatePath("/setup/agentes/general") on success', async () => {
    mockSessionPresent(true);
    patchAssistantRuntimeConfig.mockResolvedValueOnce({ id: 'cfg-1' });
    await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
      templateMarkdown: 'x',
      assistantConfig: {} as never,
    });
    expect(revalidatePathMock).toHaveBeenCalledWith('/setup/agentes/general');
  });

  it('rejects an empty id before reaching the client', async () => {
    mockSessionPresent(true);
    const result = await patchAssistantRuntimeConfigAction({
      id: '',
      templateMarkdown: 'x',
      assistantConfig: {} as never,
    });
    expect(result.ok).toBe(false);
    expect(patchAssistantRuntimeConfig).not.toHaveBeenCalled();
  });

  it('rejects when neither templateMarkdown nor assistantConfig is provided', async () => {
    mockSessionPresent(true);
    const result = await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
    });
    expect(result.ok).toBe(false);
    expect(patchAssistantRuntimeConfig).not.toHaveBeenCalled();
  });

  it('decodes a CONFIG_NOT_EDITABLE error from the client', async () => {
    mockSessionPresent(true);
    patchAssistantRuntimeConfig.mockRejectedValueOnce(
      new AssistantRuntimeError(
        409,
        'CONFIG_NOT_EDITABLE',
        'Only drafts can be edited; duplicate the row first',
      ),
    );
    const result = await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
      templateMarkdown: 'x',
      assistantConfig: {} as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('CONFIG_NOT_EDITABLE');
    }
  });

  it('preserves issues[] in the action result when present', async () => {
    mockSessionPresent(true);
    patchAssistantRuntimeConfig.mockRejectedValueOnce(
      new AssistantRuntimeError(400, 'VALIDATION_ERROR', 'bad template', [
        { path: 'templateMarkdown', message: 'unknown placeholder foo' },
      ]),
    );
    const result = await patchAssistantRuntimeConfigAction({
      id: 'cfg-1',
      templateMarkdown: 'foo',
      assistantConfig: {} as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toEqual([
        { path: 'templateMarkdown', message: 'revisá el valor ingresado' },
      ]);
    }
  });
});

describe('previewAssistantRuntimeConfigAction', () => {
  it('returns the preview response on success', async () => {
    mockSessionPresent(true);
    const preview = { renderedPrompt: 'p', unrenderedPlaceholders: [], charCount: 1, versionOfTemplate: 1 };
    previewAssistantRuntimeConfig.mockResolvedValueOnce(preview);
    const result = await previewAssistantRuntimeConfigAction({ id: 'cfg-1', session: {} });
    expect(result).toEqual({ ok: true, value: preview });
  });
});

describe('chatTestAssistantRuntimeConfigAction', () => {
  it('rejects empty messages', async () => {
    mockSessionPresent(true);
    const result = await chatTestAssistantRuntimeConfigAction({
      id: 'cfg-1',
      message: '',
    });
    expect(result.ok).toBe(false);
    expect(chatTestAssistantRuntimeConfig).not.toHaveBeenCalled();
  });

  it('passes through to the client on a non-empty message', async () => {
    mockSessionPresent(true);
    const response = { responseText: 'hi', messages: [] };
    chatTestAssistantRuntimeConfig.mockResolvedValueOnce(response);
    const result = await chatTestAssistantRuntimeConfigAction({
      id: 'cfg-1',
      message: 'Hola',
      session: { displayName: 'C' },
    });
    expect(result).toEqual({ ok: true, value: response });
    expect(chatTestAssistantRuntimeConfig).toHaveBeenCalledWith({
      id: 'cfg-1',
      message: 'Hola',
      session: { displayName: 'C' },
    });
  });
});

describe('publishAssistantRuntimeConfigAction', () => {
  it('requires admin role', async () => {
    mockSessionPresent(false);
    const result = await publishAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
    expect(publishAssistantRuntimeConfig).not.toHaveBeenCalled();
  });

  it('calls publish + revalidates on success', async () => {
    mockSessionPresent(true);
    publishAssistantRuntimeConfig.mockResolvedValueOnce({
      configId: 'cfg-1',
      previousPublishedId: null,
      status: 'published',
    });
    const result = await publishAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(result.ok).toBe(true);
    expect(revalidatePathMock).toHaveBeenCalledWith('/setup/agentes/general');
  });
});

describe('archiveAssistantRuntimeConfigAction', () => {
  it('requires admin role', async () => {
    mockSessionPresent(false);
    const result = await archiveAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
    expect(archiveAssistantRuntimeConfig).not.toHaveBeenCalled();
  });

  it('calls archive + revalidates on success', async () => {
    mockSessionPresent(true);
    archiveAssistantRuntimeConfig.mockResolvedValueOnce({ id: 'cfg-1', status: 'archived' });
    const result = await archiveAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(result.ok).toBe(true);
    expect(revalidatePathMock).toHaveBeenCalledWith('/setup/agentes/general');
  });
});

describe('duplicateAssistantRuntimeConfigAction', () => {
  it('forwards id as sourceConfigId', async () => {
    mockSessionPresent(true);
    duplicateAssistantRuntimeConfig.mockResolvedValueOnce({ id: 'cfg-2', status: 'draft' });
    const result = await duplicateAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(result.ok).toBe(true);
    expect(duplicateAssistantRuntimeConfig).toHaveBeenCalledWith('cfg-1');
  });

  it('revalidates on success', async () => {
    mockSessionPresent(true);
    duplicateAssistantRuntimeConfig.mockResolvedValueOnce({ id: 'cfg-2', status: 'draft' });
    await duplicateAssistantRuntimeConfigAction({ id: 'cfg-1' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/setup/agentes/general');
  });
});
