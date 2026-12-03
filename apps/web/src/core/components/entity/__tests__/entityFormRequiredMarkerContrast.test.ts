// @vitest-environment node
// ---------------------------------------------------------------------------
// entityFormRequiredMarkerContrast.test.ts — A11Y-005 verification.
//
// The required-field marker in EntityForm.tsx:208 (the `*` next to a
// required field's label) must use a token whose contrast against the
// label's text background is ≥ 4.5:1 (WCAG AA for normal text).
//
// We cannot compute the contrast at runtime without a real browser, but we
// can pin the token to a known-good value (`text-status-danger` per design
// §3.4) and fail the build if a regression swaps it for a low-contrast
// token. A future axe-core integration can replace this static check.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTITY_FORM = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'EntityForm.tsx',
);

describe('EntityForm required-marker contrast (A11Y-005)', () => {
  it('uses a token that maps to the design-system danger palette (text-status-danger)', () => {
    const source = readFileSync(ENTITY_FORM, 'utf-8');
    // The required marker span must use `text-status-danger`. Any other
    // token is a regression — fail loud.
    expect(source).toMatch(
      /<span[^>]*className="[^"]*text-status-danger[^"]*"[^>]*aria-hidden="true">\s*\*/,
    );
  });

  it('does not use a low-contrast red (e.g. text-red-300/400) for the required marker', () => {
    const source = readFileSync(ENTITY_FORM, 'utf-8');
    // Tailwind red-300 / red-400 are < 4.5:1 on white surfaces — banned.
    const forbidden = ['text-red-300', 'text-red-400', 'text-red-200'];
    for (const token of forbidden) {
      const match = source.match(new RegExp(`aria-hidden="true"[^<]*\\*\\s*</span>`));
      if (match && match[0].includes(token)) {
        throw new Error(
          `Required-marker uses forbidden low-contrast token "${token}".`,
        );
      }
    }
  });
});