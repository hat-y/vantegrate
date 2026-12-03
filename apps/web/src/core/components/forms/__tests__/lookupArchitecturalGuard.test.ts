// @vitest-environment node
//
// lookupArchitecturalGuard.test.ts — mechanical enforcer of the
// architectural rule for the LookupField widget.
//
// Slice 3 of feat/entity-form-prod-readiness. After the widget lands, the
// architectural-guard pattern that already pins EntityForm / FieldRenderer
// / FieldView must extend to LookupField: the widget MUST stay free of
// per-object identifiers and the `apiName=` literal so it can be reused
// for any future lookup target without leaking the current test set.
//
// This test follows the same shape as entityFormArchitecturalGuard.test.ts
// so it is mechanically identical: read the file, fail on the first
// forbidden token.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN = [
  'Customer',
  'Order',
  'Product',
  'customers',
  'orders',
  'products',
  'apiName=',
];

const FORMS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SCAN_FILES = ['LookupField.tsx'];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('LookupField architectural guard (hard fail)', () => {
  for (const fileName of SCAN_FILES) {
    it(`contains no forbidden per-object tokens in ${fileName}`, () => {
      const filePath = resolve(FORMS_DIR, fileName);
      let source: string;
      try {
        source = readFileSync(filePath, 'utf-8');
      } catch {
        // File does not exist yet — not a failure.
        return;
      }

      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        for (const token of FORBIDDEN) {
          const isWordOnly = /^\w+$/.test(token);
          const matched = isWordOnly
            ? new RegExp(`\\b${escapeRegex(token)}\\b`).test(line)
            : line.includes(token);
          if (matched) {
            const relPath = relative(FORMS_DIR, filePath);
            throw new Error(
              `Architectural guard violation: ${relPath}:${i + 1} contains forbidden token "${token}". ` +
                'LookupField MUST stay generic and not reference per-object identifiers.',
            );
          }
        }
      }

      expect(true).toBe(true);
    });
  }
});
