import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  sessionTtlSeconds,
  refreshTtlSeconds,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
} from '../session-cookie';

const ENV_KEYS = ['SESSION_TTL_SECONDS', 'REFRESH_TTL_SECONDS', 'NODE_ENV'] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};

function clearEnvKeys(): void {
  for (const key of ENV_KEYS) {
    ORIGINAL_ENV[key] = process.env[key];
    delete process.env[key];
  }
}

function restoreEnvKeys(): void {
  for (const key of ENV_KEYS) {
    const original = ORIGINAL_ENV[key];
    const env = process.env as Record<string, string | undefined>;
    if (typeof original === 'string') {
      env[key] = original;
    } else {
      delete env[key];
    }
  }
}

describe('session-cookie constants', () => {
  it('SESSION_COOKIE_NAME is vantegrate_session (regression guard)', () => {
    expect(SESSION_COOKIE_NAME).toBe('vantegrate_session');
  });

  it('REFRESH_COOKIE_NAME is vantegrate_refresh', () => {
    expect(REFRESH_COOKIE_NAME).toBe('vantegrate_refresh');
  });
});

describe('sessionTtlSeconds', () => {
  beforeEach(() => {
    clearEnvKeys();
  });

  afterEach(() => {
    restoreEnvKeys();
  });

  it('defaults to 1 hour when SESSION_TTL_SECONDS is not set', () => {
    delete process.env.SESSION_TTL_SECONDS;
    expect(sessionTtlSeconds()).toBe(60 * 60);
  });

  it('honors a positive integer SESSION_TTL_SECONDS override', () => {
    process.env.SESSION_TTL_SECONDS = '900';
    expect(sessionTtlSeconds()).toBe(900);
  });

  it('falls back to the default when the override is non-numeric', () => {
    process.env.SESSION_TTL_SECONDS = 'not-a-number';
    expect(sessionTtlSeconds()).toBe(60 * 60);
  });

  it('falls back to the default when the override is non-positive', () => {
    process.env.SESSION_TTL_SECONDS = '0';
    expect(sessionTtlSeconds()).toBe(60 * 60);
  });
});

describe('refreshTtlSeconds', () => {
  beforeEach(() => {
    clearEnvKeys();
  });

  afterEach(() => {
    restoreEnvKeys();
  });

  it('defaults to 7 days when REFRESH_TTL_SECONDS is not set', () => {
    delete process.env.REFRESH_TTL_SECONDS;
    expect(refreshTtlSeconds()).toBe(7 * 24 * 60 * 60);
  });

  it('honors a positive integer REFRESH_TTL_SECONDS override', () => {
    process.env.REFRESH_TTL_SECONDS = String(14 * 24 * 60 * 60);
    expect(refreshTtlSeconds()).toBe(14 * 24 * 60 * 60);
  });

  it('falls back to the default when the override is non-numeric', () => {
    process.env.REFRESH_TTL_SECONDS = 'banana';
    expect(refreshTtlSeconds()).toBe(7 * 24 * 60 * 60);
  });

  it('falls back to the default when the override is non-positive', () => {
    process.env.REFRESH_TTL_SECONDS = '-1';
    expect(refreshTtlSeconds()).toBe(7 * 24 * 60 * 60);
  });
});

describe('buildSessionCookieOptions', () => {
  beforeEach(() => {
    clearEnvKeys();
  });

  afterEach(() => {
    restoreEnvKeys();
  });

  it('returns the canonical flags', () => {
    const options = buildSessionCookieOptions();
    expect(options.httpOnly).toBe(true);
    expect(options.path).toBe('/');
    expect(options.sameSite).toBe('lax');
    expect(typeof options.secure).toBe('boolean');
    expect(typeof options.maxAge).toBe('number');
    expect(options.maxAge).toBeGreaterThan(0);
  });

  it('sets secure=false when NODE_ENV is not production', () => {
    delete (process.env as Record<string, string | undefined>).NODE_ENV;
    expect(buildSessionCookieOptions().secure).toBe(false);
  });

  it('sets secure=true when NODE_ENV=production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(buildSessionCookieOptions().secure).toBe(true);
  });

  it('maxAge reflects sessionTtlSeconds (default 1h)', () => {
    delete process.env.SESSION_TTL_SECONDS;
    expect(buildSessionCookieOptions().maxAge).toBe(60 * 60);
  });

  it('maxAge reflects sessionTtlSeconds (env override)', () => {
    process.env.SESSION_TTL_SECONDS = '1800';
    expect(buildSessionCookieOptions().maxAge).toBe(1800);
  });
});

describe('buildRefreshCookieOptions', () => {
  beforeEach(() => {
    clearEnvKeys();
  });

  afterEach(() => {
    restoreEnvKeys();
  });

  it('returns the same shape as buildSessionCookieOptions', () => {
    const options = buildRefreshCookieOptions();
    expect(options.httpOnly).toBe(true);
    expect(options.path).toBe('/');
    expect(options.sameSite).toBe('lax');
    expect(typeof options.secure).toBe('boolean');
    expect(typeof options.maxAge).toBe('number');
  });

  it('maxAge is at least 24h (refresh always outlives the session)', () => {
    const options = buildRefreshCookieOptions();
    expect(options.maxAge).toBeGreaterThanOrEqual(24 * 60 * 60);
  });

  it('default maxAge strictly exceeds the default session maxAge', () => {
    expect(buildRefreshCookieOptions().maxAge).toBeGreaterThan(
      buildSessionCookieOptions().maxAge,
    );
  });

  it('honors REFRESH_TTL_SECONDS for the maxAge', () => {
    process.env.REFRESH_TTL_SECONDS = String(48 * 60 * 60);
    expect(buildRefreshCookieOptions().maxAge).toBe(48 * 60 * 60);
  });

  it('sets secure=true when NODE_ENV=production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(buildRefreshCookieOptions().secure).toBe(true);
  });

  it('sets secure=false when NODE_ENV is not production', () => {
    delete (process.env as Record<string, string | undefined>).NODE_ENV;
    expect(buildRefreshCookieOptions().secure).toBe(false);
  });
});

