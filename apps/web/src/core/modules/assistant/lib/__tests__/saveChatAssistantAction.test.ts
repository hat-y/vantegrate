// @vitest-environment node
//
// Saving who the assistant is (T28b5): the screen's check is `setup:manage`, and the backend decides
// the rest, so its refusal is told in plain words.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '@/core/lib/errors/userError';

vi.mock('server-only', () => ({}));
vi.mock('@/core/auth/me', () => ({
  fetchMe: async () => ({ kind: 'ok' }),
  canManageSetup: () => true,
}));
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath }));
const update = vi.hoisted(() => vi.fn());
vi.mock('../assistantRuntimeClient', () => ({ updateChatAssistant: update }));

const { saveChatAssistantAction } = await import('../assistantRuntimeActions');

beforeEach(() => vi.clearAllMocks());

describe('saveChatAssistantAction', () => {
  it('saves what was chosen, leaving out what was left with nobody', async () => {
    const value = { people: [], bots: [] };
    update.mockResolvedValue(value);

    await expect(saveChatAssistantAction({ userId: null, botId: 'acme-web' })).resolves.toEqual({
      ok: true,
      value,
    });

    expect(update).toHaveBeenCalledWith({ userId: undefined, botId: 'acme-web' });
    expect(revalidatePath).toHaveBeenCalledWith('/setup/agentes/general');
  });

  it('tells a refusal of the backend without internal words', async () => {
    update.mockRejectedValue(new BackendError(403));

    const result = await saveChatAssistantAction({ userId: 'u-1', botId: null });

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toBe('No tenés permisos para realizar esta acción.');
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
