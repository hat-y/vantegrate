import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveBackBaseUrl,
  normalizeBackBaseUrl,
} from './backBaseUrl';

describe('backBaseUrl', () => {
  const originalBackUrl = process.env.BACK_URL;

  beforeEach(() => {
    delete process.env.BACK_URL;
  });

  afterEach(() => {
    if (originalBackUrl === undefined) {
      delete process.env.BACK_URL;
    } else {
      process.env.BACK_URL = originalBackUrl;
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
  });
});
