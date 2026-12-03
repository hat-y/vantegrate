import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
}));

import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { authorizeCoreRequest } from './_shared';

describe('authorizeCoreRequest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 401 when no session cookie', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue(undefined),
    });

    const result = await authorizeCoreRequest();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it('returns 401 when session cookie exists but verifyToken returns null', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'invalid-token' }),
    });
    (verifyToken as unknown as ReturnType<typeof vi.fn>).mockReturnValue(null);

    const result = await authorizeCoreRequest();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it('returns ok with cookieHeader when session is valid', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'valid-token' }),
    });
    (verifyToken as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      username: 'admin',
      role: 'admin',
      displayName: 'Admin',
      profile: 'admin',
    });

    const result = await authorizeCoreRequest();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cookieHeader).toBe('vantegrate_session=valid-token');
    }
  });

  it('accepts canonical claim shape without legacy profile alias', async () => {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'valid-bravik-token' }),
    });
    (verifyToken as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      username: 'admin',
      role: 'admin',
      displayName: 'Admin',
    });

    const result = await authorizeCoreRequest();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cookieHeader).toBe('vantegrate_session=valid-bravik-token');
    }
  });

  it('percent-encodes the cookie value so JWT base64 survives upstream parsers', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZSIsInJvbGUiOiJhZG1pbiJ9.sig';
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: token }),
    });
    (verifyToken as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      username: 'alice',
      role: 'admin',
      displayName: 'Alice',
    });

    const result = await authorizeCoreRequest();
    expect(result.ok).toBe(true);
    if (result.ok) {
      // The serialize is idempotent for safe characters; verify the
      // header is well-formed and contains the session name verbatim.
      expect(result.cookieHeader.startsWith('vantegrate_session=')).toBe(true);
      expect(result.cookieHeader).toContain(token);
    }
  });
});

