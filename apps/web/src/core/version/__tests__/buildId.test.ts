import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), 'build-id-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.stubEnv('NODE_ENV', 'production');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const version = async () => (await import('@/app/api/version/route')).GET();
const built = (id: string) => {
  mkdirSync(join(dir, '.next'));
  writeFileSync(join(dir, '.next', 'BUILD_ID'), id);
};

describe('GET /api/version', () => {
  it('answers the build that is serving, never from a cache', async () => {
    built('abc123\n');
    const res = await version();
    expect(await res.json()).toEqual({ id: 'abc123' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers null without a build, and in development', async () => {
    expect(await (await version()).json()).toEqual({ id: null });
    built('abc123');
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    expect(await (await version()).json()).toEqual({ id: null });
  });
});
