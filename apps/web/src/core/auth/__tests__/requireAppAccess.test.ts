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

vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({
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
    expect(appNameForCorePath(['arconte', 'run'])).toBe('arconte');
    // Data routes are not gated by app visibility (S29): Rust decides by object grants.
    for (const head of ['orders', 'objects', 'products', 'customers', 'categories', 'chat']) {
      expect(appNameForCorePath([head, 'abc']), head).toBeNull();
    }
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

  it('allows access only with app.<key>:visible (Rust app_visible)', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue(['app.sellium:visible']);
    await expect(requireAppAccess('sellium')).resolves.toBeUndefined();
  });

  it('denies by default: no app grants, another app, or the old :available string', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    for (const grants of [
      [],
      ['customers:read', 'tab.sellium.customers:available'],
      ['app.arconte:visible'],
      ['app.sellium:available'],
      ['app.sellium:visible', 'app.sellium:hidden'],
    ]) {
      mockFetchEffectiveGrants.mockResolvedValue(grants);
      await expect(requireAppAccess('sellium'), grants.join(',')).rejects.toMatchObject({
        statusCode: 403,
        code: 'APP_DENIED',
      });
    }
  });

  it('page guard: redirects when the app has no visible grant', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue([]);
    await expect(assertAppAccessOrRedirect('arconte')).rejects.toThrow(
      'REDIRECT:/acceso-denegado?app=arconte',
    );
    mockFetchEffectiveGrants.mockResolvedValue(['app.arconte:visible']);
    await expect(assertAppAccessOrRedirect('arconte')).resolves.toBeUndefined();
  });

  it('redirects deep links off a hidden app', async () => {
    mockCookiesGet.mockReturnValue({ value: 'tok' });
    mockFetchEffectiveGrants.mockResolvedValue(['app.sellium:hidden']);
    await expect(assertAppAccessOrRedirect('sellium')).rejects.toThrow(
      'REDIRECT:/acceso-denegado?app=sellium',
    );
  });

  describe('fail-closed when /me is unavailable', () => {
    const upstream = (status: number) => Object.assign(new Error('me'), { status });

    it('API guard: 503 PERMISSIONS_UNAVAILABLE (not a pass) on a /me failure', async () => {
      mockCookiesGet.mockReturnValue({ value: 'tok' });
      mockFetchEffectiveGrants.mockRejectedValue(upstream(500));
      await expect(requireAppAccess('sellium')).rejects.toMatchObject({
        statusCode: 503,
        code: 'PERMISSIONS_UNAVAILABLE',
      });
    });

    it('API guard: a /me 401 stays 401', async () => {
      mockCookiesGet.mockReturnValue({ value: 'tok' });
      mockFetchEffectiveGrants.mockRejectedValue(upstream(401));
      await expect(requireAppAccess('sellium')).rejects.toMatchObject({
        statusCode: 401,
        code: 'UNAUTHORIZED',
      });
    });

    it('page guard: a server or network /me failure is an error screen, never «acceso denegado»', async () => {
      mockCookiesGet.mockReturnValue({ value: 'tok' });
      for (const failure of [upstream(500), upstream(502), new TypeError('fetch failed')]) {
        mockFetchEffectiveGrants.mockRejectedValue(failure);
        await expect(assertAppAccessOrRedirect('sellium')).rejects.toMatchObject({
          statusCode: 503,
          code: 'PERMISSIONS_UNAVAILABLE',
        });
      }
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it('page guard: a /me 403 is a real denial', async () => {
      mockCookiesGet.mockReturnValue({ value: 'tok' });
      mockFetchEffectiveGrants.mockRejectedValue(upstream(403));
      await expect(assertAppAccessOrRedirect('sellium')).rejects.toThrow(
        'REDIRECT:/acceso-denegado?app=sellium',
      );
    });

    it('page guard: a refused session goes to logout', async () => {
      mockCookiesGet.mockReturnValue({ value: 'tok' });
      mockFetchEffectiveGrants.mockRejectedValue(upstream(401));
      await expect(assertAppAccessOrRedirect('sellium')).rejects.toThrow(
        'REDIRECT:/api/auth/logout',
      );
    });
  });
});
