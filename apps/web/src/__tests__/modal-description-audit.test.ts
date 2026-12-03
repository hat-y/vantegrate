// @vitest-environment node
// ---------------------------------------------------------------------------
// modal-description-audit.test.ts — FE-002 snapshot enumeration.
//
// Iterates every JSX usage of <Modal>, <EntityFormModal>, and <ConfirmDialog>
// in src/ and asserts each carries a `description` prop OR a file-level
// `// modal-no-description: <reason>` annotation. The local ESLint rule
// enforces the same contract at lint-time; this test enforces it at
// test-time so a regression that bypasses lint (e.g. new file without the
// rule in scope) is still caught.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const SRC_DIR = join(PROJECT_ROOT, 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === '.next' || entry === 'dist') continue;
      walk(full, out);
    } else if (full.endsWith('.tsx') || full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('modal-description audit (FE-002)', () => {
  const files = walk(SRC_DIR);

  it('every <Modal|EntityFormModal|ConfirmDialog> JSX usage has description or annotation', () => {
    const violations: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      // Skip the implementation files (they declare the component itself).
      if (file.endsWith('Modal.tsx') || file.endsWith('ConfirmDialog.tsx')) continue;

      const hasFileAnnotation = /modal-no-description\s*:/i.test(text);
      if (hasFileAnnotation) continue;

      // Naive scanner: every <Modal|EntityFormModal|ConfirmDialog JSX opening
      // tag must be followed by a description= attr within the same line or
      // the next line. We tolerate simple whitespace.
      const re = /<((?:EntityFormModal|Modal|ConfirmDialog))\b([^>]*?)\/?>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const attrs = m[2];
        if (!/\bdescription\s*=/.test(attrs)) {
          violations.push(
            `${relative(PROJECT_ROOT, file)} — <${m[1]}> missing description=`,
          );
        }
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `Found ${violations.length} JSX usage(s) without description= prop:\n  ` +
          violations.join('\n  '),
      );
    }
    expect(true).toBe(true);
  });
});