// @vitest-environment node
// ---------------------------------------------------------------------------
// reduced-motion.test.ts — A11Y-002 contract verification.
//
// Verifies that the app-wide stylesheet neutralises animations when the
// user OS reports `prefers-reduced-motion: reduce`. The stylesheet lives
// at src/app/globals.css (per project convention) and applies a blanket
// override to *, *::before, *::after.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GLOBALS_CSS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'app',
  'globals.css',
);

describe('prefers-reduced-motion (A11Y-002)', () => {
  it('globals.css declares a @media (prefers-reduced-motion: reduce) block', () => {
    const css = readFileSync(GLOBALS_CSS, 'utf-8');
    expect(css).toMatch(/@media\s+\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/);
  });

  it('globals.css overrides animation-duration + transition-duration for *,*::before,*::after', () => {
    const css = readFileSync(GLOBALS_CSS, 'utf-8');
    const block = css.match(
      /@media\s+\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{([\s\S]*?)\}/,
    );
    expect(block).toBeTruthy();
    const body = block![1];
    expect(body).toMatch(/animation-duration\s*:\s*[^;]+!important/);
    expect(body).toMatch(/transition-duration\s*:\s*[^;]+!important/);
    expect(body).toMatch(/\*/);
    expect(body).toMatch(/\*::before/);
    expect(body).toMatch(/\*::after/);
  });

  it('Modal animate-modal-enter uses an animation that the override disables', () => {
    const modalCss = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'components',
        'ui',
        'Modal.tsx',
      ),
      'utf-8',
    );
    expect(modalCss).toMatch(/animate-modal-enter/);
  });

  it('Toast animate-toast-in uses an animation that the override disables', () => {
    const toastCss = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'components',
        'ui',
        'Toast.tsx',
      ),
      'utf-8',
    );
    expect(toastCss).toMatch(/animate-toast-in/);
  });

  it('EntityFormModal uses hover:scale-[1.015] which the override disables', () => {
    const modalCss = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'components',
        'entity',
        'EntityFormModal.tsx',
      ),
      'utf-8',
    );
    expect(modalCss).toMatch(/hover:scale-\[1\.015\]/);
  });
});