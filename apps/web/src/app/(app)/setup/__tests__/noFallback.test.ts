// S4: React keeps a Suspense fallback on screen for at least 300 ms, so a `loading.tsx` above a
// Setup page makes every click in its menu wait that long. The menu entry says it is loading
// instead (`SetupSidebar`).

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = path.resolve(__dirname, '../../..');
const SETUP = path.resolve(__dirname, '..');

const fallbacks = (dir: string) => ['loading.tsx', 'loading.ts', 'loading.jsx', 'loading.js']
  .map((name) => path.join(dir, name))
  .filter(existsSync);

const under = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== '__tests__')
    .flatMap((e) => [path.join(dir, e.name), ...under(path.join(dir, e.name))]);

describe('Setup navigation', () => {
  it('has no loading fallback over any of its pages', () => {
    const above = [APP, path.join(APP, '(app)'), SETUP];
    expect([...above, ...under(SETUP)].flatMap(fallbacks).map((f) => path.relative(APP, f))).toEqual([]);
  });
});
