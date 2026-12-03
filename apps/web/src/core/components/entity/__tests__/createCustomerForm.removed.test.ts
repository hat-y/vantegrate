import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

// ---------------------------------------------------------------------------
// REQ-GEN-011: CreateCustomerForm.tsx SHALL be deprecated and removed.
//
// This test asserts that no production source file (excluding comments and
// excluded paths) imports or references CreateCustomerForm. The original
// implementation read a single file (CustomersTable.tsx) and asserted
// only-comment references there. That per-file scan is obsolete now that
// the legacy CustomersTable.tsx and its peers have been deleted; the
// invariant is now enforced repo-wide.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const SCAN_ROOTS = ['src'];
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx']);
// Files that may legitimately mention the name in a comment or as a
// literal string in a test (this test file itself, plus any other
// removal-test fixture).
const EXCLUDED_PATHS = [
  'src/core/components/entity/__tests__/createCustomerForm.removed.test.ts',
  'src/custom/components/entity/__tests__/createCustomerForm.removed.test.ts',
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, acc);
    } else if (st.isFile()) {
      const ext = full.slice(full.lastIndexOf('.'));
      if (SCAN_EXTENSIONS.has(ext)) acc.push(full);
    }
  }
  return acc;
}

function isExcluded(path: string): boolean {
  return EXCLUDED_PATHS.some((ex) => path.includes(ex));
}

describe('CreateCustomerForm deprecation (REQ-GEN-011)', () => {
  it('file no longer exists on disk', () => {
    expect(() =>
      readFileSync(
        resolve(REPO_ROOT, 'src', 'custom', 'pages', 'customers', 'CreateCustomerForm.tsx'),
        'utf-8',
      ),
    ).toThrow();
  });

  it('no source file outside the allowed list imports or references CreateCustomerForm', () => {
    const files: string[] = [];
    for (const root of SCAN_ROOTS) {
      walk(resolve(REPO_ROOT, root), files);
    }
    const hits: Array<{ file: string; line: number; text: string }> = [];
    for (const file of files) {
      if (isExcluded(file)) continue;
      const content = readFileSync(file, 'utf-8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.includes('CreateCustomerForm')) continue;
        const trimmed = line.trim();
        // Allow comments only.
        if (
          trimmed.startsWith('//') ||
          trimmed.startsWith('*') ||
          trimmed.startsWith('/*') ||
          trimmed.startsWith('{/*') ||
          trimmed.startsWith('*/')
        ) {
          continue;
        }
        hits.push({ file: file.replace(REPO_ROOT + '/', ''), line: i + 1, text: trimmed });
      }
    }
    if (hits.length > 0) {
      const report = hits
        .slice(0, 10)
        .map((h) => `  ${h.file}:${h.line}: ${h.text}`)
        .join('\n');
      throw new Error(
        `CreateCustomerForm is referenced outside comments in ${hits.length} file(s):\n${report}`,
      );
    }
    expect(hits).toEqual([]);
  });
});
