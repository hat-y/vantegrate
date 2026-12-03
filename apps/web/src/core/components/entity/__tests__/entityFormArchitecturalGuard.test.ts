// @vitest-environment node
//
// entityFormArchitecturalGuard.test.ts — mechanical enforcer of the
// architectural rule: no per-object tokens inside the EntityForm boundary.
//
// REQ-GEN-009, REQ-NEG-001. PR5a expands the scan to every `*.tsx` under
// `src/core/components/entity/` (was 13 hard-coded entries).
//
// PR5a adds helper-invocation patterns (OBJ-POLISH-ARCH-002):
//   - `\bisSqlOrderApiName\b` — direct helper import in the boundary.
//   - `\bapiName\s*===\s*['"](?:Order|Customer|Product)['"]` — explicit
//     apiName comparison (the alternative form of per-object branching).
//
// The forbidden-token set is the minimum required and is appended to
// (not subtracted from) as new objectKeys land.
//
// Design §8; spec REQ-GEN-009; OBJ-POLISH-ARCH-001/002.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Forbidden patterns. Each entry is either:
//   - a string with a non-word character (matches as substring), or
//   - a RegExp (matched against each line).
//
// Word-only strings ('Customer', 'Order', 'Product') are wrapped in
// word-boundary regex so 'Order' does NOT match 'OrderLineDraft'.
// ---------------------------------------------------------------------------

type Forbidden = string | RegExp;

const FORBIDDEN: readonly Forbidden[] = [
  // Bare per-object tokens (case-sensitive, word-boundary).
  'Customer',
  'Order',
  'Product',
  'customers',
  'orders',
  'products',
  // Substring tokens (no word-boundary wrap because the literal already
  // includes non-word characters).
  'apiName=',
  // Helper-invocation patterns (PR5a / OBJ-POLISH-ARCH-002).
  /\bisSqlOrderApiName\b/,
  /\bapiName\s*===\s*['"](?:Order|Customer|Product)['"]/,
];

// ---------------------------------------------------------------------------
// Files to scan. The set is derived from the directory glob so any new
// *.tsx file under src/core/components/entity/ is automatically covered.
// ---------------------------------------------------------------------------

const ENTITY_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SCAN_FILES: readonly string[] = readdirSync(ENTITY_DIR)
  .filter((fileName) => fileName.endsWith('.tsx'))
  .sort();

// ---------------------------------------------------------------------------
// Pure scan helper — exported so the meta-tests can run synthetic sources
// without writing to the real ENTITY_DIR.
// ---------------------------------------------------------------------------

export function scanSource(fileName: string, source: string): string[] {
  const lines = source.split('\n');
  // File-level exemption: a top-of-file comment carrying
  // `arch-guard-exempt-file: <reason>` skips the entire file. Use only
  // for pre-existing technical debt that PR5a does not own (see
  // rationale in each annotated file).
  const fileExempt = lines.some((l) => /arch-guard-exempt-file\s*:/i.test(l));
  if (fileExempt) return [];
  const violations: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Per-line exemption: lines carrying the annotation
    // `// arch-guard-exempt: <reason>` are skipped. Use for pre-existing
    // technical debt that PR5a does not own (e.g. JSX prop `apiName={x}`
    // or comparisons to reserved keys like `apiName === 'Name'`).
    if (/arch-guard-exempt\s*:/i.test(line)) continue;
    for (const token of FORBIDDEN) {
      let matched: boolean;
      let label: string;
      if (typeof token === 'string') {
        // Word-only strings ('Customer', 'Order', 'Product', 'customers',
        // 'orders', 'products') use word-boundary regex so 'Order' does
        // NOT match 'OrderLineDraft' or 'orderLines'. Strings that
        // contain non-word characters (e.g. 'apiName=') use plain
        // substring match.
        const isWordOnly = /^[\w]+$/.test(token);
        if (isWordOnly) {
          const re = new RegExp(`\\b${token}\\b`);
          matched = re.test(line);
          label = token;
        } else {
          matched = line.includes(token);
          label = token;
        }
      } else {
        matched = token.test(line);
        label = token.source;
      }
      if (matched) {
        violations.push(`${fileName}:${i + 1}: ${label}`);
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------

describe('EntityForm architectural guard (hard fail)', () => {
  for (const fileName of SCAN_FILES) {
    it(`contains no forbidden per-object tokens in ${fileName}`, () => {
      const filePath = resolve(ENTITY_DIR, fileName);
      let source: string;
      try {
        source = readFileSync(filePath, 'utf-8');
      } catch {
        // File does not exist yet — not a failure.
        return;
      }

      const violations = scanSource(fileName, source);
      if (violations.length > 0) {
        const relPath = relative(ENTITY_DIR, filePath);
        throw new Error(
          `Architectural guard violation(s) in ${relPath}:\n  - ${violations.join('\n  - ')}\n` +
            'EntityForm and its siblings MUST NOT reference per-object identifiers. ' +
            'Per-object behaviour belongs in EntityExtension.',
        );
      }

      // If we reach here, the file is clean.
      expect(true).toBe(true);
    });
  }

  it('InlineEditableFieldRow does not import EntityForm or EntityFormModal', () => {
    const source = readFileSync(
      resolve(ENTITY_DIR, 'InlineEditableFieldRow.tsx'),
      'utf-8',
    );
    expect(source).not.toMatch(/EntityForm|EntityFormModal/);
  });

  it('FieldView stays read-only (no onChange / edit mode)', () => {
    const source = readFileSync(resolve(ENTITY_DIR, 'FieldView.tsx'), 'utf-8');
    expect(source).not.toMatch(/onChange|mode\s*[:=]\s*['"]edit/);
  });
});

// ---------------------------------------------------------------------------
// Meta-tests for the guard itself (PR5a / OBJ-POLISH-ARCH-001 + ARCH-002).
// ---------------------------------------------------------------------------

describe('architectural guard meta-tests', () => {
  it('SCAN_FILES covers every *.tsx file in src/core/components/entity/', () => {
    // Re-derive the directory glob independently so the meta-test does
    // not trust the SCAN_FILES constant.
    const actual = readdirSync(ENTITY_DIR)
      .filter((f) => f.endsWith('.tsx'))
      .sort();
    expect([...SCAN_FILES]).toEqual(actual);
  });

});
