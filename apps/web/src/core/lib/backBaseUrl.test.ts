import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveBackBaseUrl,
  normalizeBackBaseUrl,
} from './backBaseUrl';

describe('backBaseUrl', () => {
  const KEYS = ['BACK_URL', 'BRAVIK_BACK_URL', 'CHAT_BACKEND_URL'] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  describe('normalizeBackBaseUrl', () => {
    it('strips a single trailing slash', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001/')).toBe(
        'http://localhost:3001',
      );
    });

    it('strips multiple trailing slashes', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001///')).toBe(
        'http://localhost:3001',
      );
    });

    it('strips a trailing /api segment', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001/api')).toBe(
        'http://localhost:3001',
      );
    });

    it('strips a trailing /api/ segment with slash', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001/api/')).toBe(
        'http://localhost:3001',
      );
    });

    it('is case-insensitive when stripping /api', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001/API')).toBe(
        'http://localhost:3001',
      );
    });

    it('leaves host-only URLs untouched', () => {
      expect(normalizeBackBaseUrl('http://localhost:3001')).toBe(
        'http://localhost:3001',
      );
    });
  });

  describe('resolveBackBaseUrl', () => {
    it('uses BACK_URL from the environment', () => {
      process.env.BACK_URL = 'http://bravik-back:3000';
      expect(resolveBackBaseUrl()).toBe('http://bravik-back:3000');
    });

    it('strips a trailing /api from BACK_URL', () => {
      process.env.BACK_URL = 'http://bravik-back:3000/api';
      expect(resolveBackBaseUrl()).toBe('http://bravik-back:3000');
    });

    it('falls back to :3001 when BACK_URL is unset', () => {
      expect(resolveBackBaseUrl()).toBe('http://localhost:3001');
    });

    it('falls back to :3001 when BACK_URL is an empty string', () => {
      process.env.BACK_URL = '';
      expect(resolveBackBaseUrl()).toBe('http://localhost:3001');
    });

    it('honors the explicit override', () => {
      expect(resolveBackBaseUrl({ override: 'http://override:4000' })).toBe(
        'http://override:4000',
      );
    });

    it('override wins over BACK_URL', () => {
      process.env.BACK_URL = 'http://bravik-back:3000';
      expect(resolveBackBaseUrl({ override: 'http://override:4000' })).toBe(
        'http://override:4000',
      );
    });

    it('honors a custom fallback when BACK_URL is unset', () => {
      expect(resolveBackBaseUrl({ fallback: 'http://staging:3001' })).toBe(
        'http://staging:3001',
      );
    });

    it('uses BACK_URL and ignores the custom fallback', () => {
      process.env.BACK_URL = 'http://bravik-back:3000';
      expect(resolveBackBaseUrl({ fallback: 'http://staging:3001' })).toBe(
        'http://bravik-back:3000',
      );
    });

    it('prefers BACK_URL over CHAT_BACKEND_URL', () => {
      process.env.BACK_URL = 'http://a:1';
      process.env.CHAT_BACKEND_URL = 'http://c:3';
      expect(resolveBackBaseUrl()).toBe('http://a:1');
    });

    it('ignores the removed BRAVIK_BACK_URL alias', () => {
      process.env.BRAVIK_BACK_URL = 'http://b:2';
      expect(resolveBackBaseUrl()).toBe('http://localhost:3001');
      process.env.CHAT_BACKEND_URL = 'http://c:3';
      expect(resolveBackBaseUrl()).toBe('http://c:3');
    });

    it('uses CHAT_BACKEND_URL when BACK_URL is empty', () => {
      process.env.BACK_URL = '';
      process.env.CHAT_BACKEND_URL = 'http://c:3';
      expect(resolveBackBaseUrl()).toBe('http://c:3');
    });

    it('uses CHAT_BACKEND_URL as the alias before the default', () => {
      process.env.CHAT_BACKEND_URL = 'http://c:3';
      expect(resolveBackBaseUrl()).toBe('http://c:3');
    });

    it('strips a trailing /api and slashes from an alias', () => {
      process.env.CHAT_BACKEND_URL = 'http://c:3/api/';
      expect(resolveBackBaseUrl()).toBe('http://c:3');
    });
  });
});
