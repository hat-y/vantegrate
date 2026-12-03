import { describe, it, expect } from 'vitest';
import type { Role, SessionClaims } from '../jwt';
import { hasAdminClaims, normalizeClaims } from '../jwt';

describe('Role', () => {
  it('is exported as a discriminated union', () => {
    // Type-level check: assigning literal values
    const admin: Role = 'admin';
    const user: Role = 'user';

    expect(admin).toBe('admin');
    expect(user).toBe('user');
  });
});

describe('SessionClaims', () => {
  it('accepts the expected shape', () => {
    const claims: SessionClaims = {
      username: 'testuser',
      role: 'admin',
      displayName: 'Test User',
      expiresAt: '2026-01-01T00:00:00.000Z',
    };

    expect(claims.username).toBe('testuser');
    expect(claims.role).toBe('admin');
    expect(claims.displayName).toBe('Test User');
    expect(claims.expiresAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('requires username and role and displayName', () => {
    const claims: SessionClaims = {
      username: 'minimal',
      role: 'user',
      displayName: 'Minimal User',
    };

    expect(claims).toBeDefined();
  });

  it('allows optional expiresAt to be omitted', () => {
    const claims: SessionClaims = {
      username: 'noexpiry',
      role: 'user',
      displayName: 'No Expiry',
    };

    expect(claims.expiresAt).toBeUndefined();
  });
});

describe('hasAdminClaims', () => {
  it('returns true for admin role', () => {
    const claims: SessionClaims = {
      username: 'adminuser',
      role: 'admin',
      displayName: 'Admin User',
    };

    expect(hasAdminClaims(claims)).toBe(true);
  });

  it('returns false for user role', () => {
    const claims: SessionClaims = {
      username: 'regular',
      role: 'user',
      displayName: 'Regular User',
    };

    expect(hasAdminClaims(claims)).toBe(false);
  });

  it('returns false for null', () => {
    expect(hasAdminClaims(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(hasAdminClaims(undefined)).toBe(false);
  });
});

describe('normalizeClaims', () => {
  it('returns null for non-object input', () => {
    expect(normalizeClaims(null)).toBeNull();
    expect(normalizeClaims(undefined)).toBeNull();
    expect(normalizeClaims('string')).toBeNull();
    expect(normalizeClaims(42)).toBeNull();
  });

  it('returns null when no username or sub present', () => {
    expect(normalizeClaims({ role: 'admin' })).toBeNull();
  });

  it('coerces username from sub when username missing', () => {
    const result = normalizeClaims({ sub: 'fromsub', role: 'user' });
    expect(result).not.toBeNull();
    expect(result!.username).toBe('fromsub');
    expect(result!.role).toBe('user');
  });

  it('uses username over sub when both present', () => {
    const result = normalizeClaims({ username: 'direct', sub: 'ignored', role: 'admin' });
    expect(result).not.toBeNull();
    expect(result!.username).toBe('direct');
  });

  it('defaults displayName to username when missing', () => {
    const result = normalizeClaims({ username: 'nobody', role: 'user' });
    expect(result).not.toBeNull();
    expect(result!.displayName).toBe('nobody');
  });

  it('uses explicit displayName when present', () => {
    const result = normalizeClaims({
      username: 'login',
      role: 'admin',
      displayName: 'Full Name',
    });
    expect(result).not.toBeNull();
    expect(result!.displayName).toBe('Full Name');
  });

  it('coerces non-admin roles to user', () => {
    const result = normalizeClaims({ username: 'x', role: 'superadmin' });
    expect(result).not.toBeNull();
    expect(result!.role).toBe('user');
  });

  it('treats platform role_key=admin as admin when role is absent', () => {
    const result = normalizeClaims({ sub: '18efb8d5-8217-44d6-9508-65532a34891b', role_key: 'admin' });
    expect(result).not.toBeNull();
    expect(result!.role).toBe('admin');
    expect(hasAdminClaims(result)).toBe(true);
  });

  it('sets expiresAt from numeric exp claim', () => {
    const expTime = Math.floor(Date.now() / 1000) + 3600;
    const result = normalizeClaims({ username: 'timed', role: 'user', exp: expTime });
    expect(result).not.toBeNull();
    expect(result!.expiresAt).toBe(new Date(expTime * 1000).toISOString());
  });
});
