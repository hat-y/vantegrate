// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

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

const fetchEffectiveGrantsMock = vi.fn();
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({
  fetchEffectiveGrants: (...args: unknown[]) =>
    fetchEffectiveGrantsMock(...args),
}));

const listAssistantRuntimeConfigs = vi.fn();
const applyPublishedAssistantPersonality = vi.fn();
vi.mock('@/core/modules/assistant/lib/assistantRuntimeClient', () => ({
  listAssistantRuntimeConfigs: (...args: unknown[]) =>
    listAssistantRuntimeConfigs(...args),
  applyPublishedAssistantPersonality: (...args: unknown[]) =>
    applyPublishedAssistantPersonality(...args),
}));

const {
  getPublishedAssistantPersonalityAction,
  applyAssistantPersonalityAction,
} = await import('./assistantPersonalityActions');

import type { AssistantConfig } from '@/core/types/assistantRuntime';

const personality: AssistantConfig = {
  identity: { name: 'Lina', role: 'Asesora comercial' },
  communication: {
    language: 'es-AR',
    formality: 'cercano-profesional',
    regionalStyle: 'neutro',
    verbosity: 'breve',
    technicalLevel: 'intermedio',
    emojiPolicy: 'emojis mínimos',
  },
  conversation: { askNamePolicy: 'once_if_unknown' },
  commercial: { primaryCta: 'Conocé nuestros planes' },
};

function mockSession(role: string): void {
  cookiesMock.mockResolvedValue({
    get: vi.fn().mockReturnValue({ value: 'session-token' }),
  });
  verifyTokenMock.mockReturnValue({
    username: role,
    role,
    displayName: role,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getPublishedAssistantPersonalityAction', () => {
  it('rejects missing session', async () => {
    cookiesMock.mockResolvedValue({ get: vi.fn().mockReturnValue(undefined) });
    const result = await getPublishedAssistantPersonalityAction();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('UNAUTHORIZED');
  });

  it('allows admin without checking grants', async () => {
    mockSession('admin');
    listAssistantRuntimeConfigs.mockResolvedValueOnce({
      items: [
        {
          id: 'pub-1',
          status: 'published',
          version: 4,
          assistantConfig: personality,
        },
      ],
      count: 1,
    });
    const result = await getPublishedAssistantPersonalityAction();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value?.version).toBe(4);
      expect(result.value?.assistantConfig.identity.name).toBe('Lina');
    }
    expect(fetchEffectiveGrantsMock).not.toHaveBeenCalled();
  });

  it('allows operator with setup:manage', async () => {
    mockSession('operator');
    fetchEffectiveGrantsMock.mockResolvedValueOnce(['tool.chat-console-read:execute', 'setup:manage']);
    listAssistantRuntimeConfigs.mockResolvedValueOnce({ items: [], count: 0 });
    const result = await getPublishedAssistantPersonalityAction();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBeNull();
  });

  it('forbids operator without the grant when /me has keys', async () => {
    mockSession('operator');
    fetchEffectiveGrantsMock.mockResolvedValueOnce(['tool.chat-console-read:execute', 'tool.chat-console-send:execute']);
    const result = await getPublishedAssistantPersonalityAction();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
    expect(listAssistantRuntimeConfigs).not.toHaveBeenCalled();
  });

  it('forbids operator when /me returns no grants', async () => {
    mockSession('operator');
    fetchEffectiveGrantsMock.mockResolvedValueOnce([]);
    const result = await getPublishedAssistantPersonalityAction();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
    expect(listAssistantRuntimeConfigs).not.toHaveBeenCalled();
  });
});

describe('applyAssistantPersonalityAction', () => {
  it('applies personality and revalidates chat + setup', async () => {
    mockSession('admin');
    applyPublishedAssistantPersonality.mockResolvedValueOnce({
      id: 'pub-2',
      status: 'published',
      version: 5,
      assistantConfig: personality,
    });
    const result = await applyAssistantPersonalityAction(personality);
    expect(result.ok).toBe(true);
    expect(applyPublishedAssistantPersonality).toHaveBeenCalledWith(personality);
    expect(revalidatePathMock).toHaveBeenCalledWith('/setup/agentes/general');
    expect(revalidatePathMock).toHaveBeenCalledWith('/sellium/chat-console');
  });

  it('rejects operator without grant', async () => {
    mockSession('operator');
    fetchEffectiveGrantsMock.mockResolvedValueOnce(['tool.chat-console-read:execute']);
    const result = await applyAssistantPersonalityAction(personality);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('FORBIDDEN');
    expect(applyPublishedAssistantPersonality).not.toHaveBeenCalled();
  });
});
