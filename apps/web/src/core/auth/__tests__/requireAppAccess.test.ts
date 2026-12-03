import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockCookiesGet = vi.fn();
const mockFetchEffectiveGrants = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: mockCookiesGet }),
}));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock('@/custom/lib/permissions/fetchEffectiveGrants', () => ({
  fetchEffectiveGrants: (...args: unknown[]) =>
    mockFetchEffectiveGrants(...args),
}));

const { assertAppAccessOrRedirect, requireAppAccess, appNameForCorePath } =
  await vi.importActual<typeof import('@/core/auth/requireAppAccess')>(
    '@/core/auth/requireAppAccess',
  );

describe('requireAppAccess', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps core proxy heads to apps', () => {
    expect(appNameForCorePath(['orders', 'abc'])).toBe('sellium');
    expect(appNameForCorePath(['arconte', 'run'])).toBe('arconte');
    expect(appNameForCorePath(['auth', 'me'])).toBeNull();
  });

  it('throws APP_DENIED when the profile hides the app', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue(['app.sellium:hidden']);
    await expect(requireAppAccess('sellium')).rejects.toMatchObject({
      statusCode: 403,
      code: 'APP_DENIED',
    });
  });

  it('allows access when the app is not hidden', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue(['app.arconte:available']);
    await expect(requireAppAccess('sellium')).resolves.toBeUndefined();
  });

  it('redirects deep links off a hidden app', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue(['app.sellium:hidden']);
    await expect(assertAppAccessOrRedirect('sellium')).rejects.toThrow(
      'REDIRECT:/acceso-denegado?app=sellium',
    );
  });
});
