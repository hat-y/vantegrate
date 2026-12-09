// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const { fetchEffectiveGrants } = await vi.importActual<{
  fetchEffectiveGrants: (cookieHeader: string) => Promise<readonly string[]>;
}>('@/custom/lib/permissions/fetchEffectiveGrants');

describe('fetchEffectiveGrants', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns user.permissions from /api/v1/auth/me', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          user: {
            role_key: 'operator',
            permissions: ['products:read', 'products:write'],
          },
        }),
      }),
    );

    const grants = await fetchEffectiveGrants('vantegrate_session=abc');

    expect(grants).toEqual(['products:read', 'products:write']);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v1\/auth\/me$/),
      expect.objectContaining({
        headers: expect.objectContaining({
          Cookie: 'vantegrate_session=abc',
        }),
      }),
    );
  });

  it('throws on a malformed /me (no permissions list): never an empty grant list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: {} }) }),
    );
    await expect(fetchEffectiveGrants('vantegrate_session=odd')).rejects.toMatchObject({
      status: 502,
    });
  });

  it('throws when /me is not ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({}),
      }),
    );

    await expect(fetchEffectiveGrants('vantegrate_session=bad')).rejects.toMatchObject({
      status: 401,
    });
  });
});
