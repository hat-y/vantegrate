// @vitest-environment node
// ---------------------------------------------------------------------------
// archGuardSyntheticViolation.test.ts — synthetic-violation meta-tests for
// the EntityForm architectural guard (PR5a / OBJ-POLISH-ARCH-001/002).
//
// Lives under `src/core/lib/registry/__tests__/` (NOT under
// `src/core/components/entity/__tests__/`) so its synthetic source strings
// — which intentionally contain the forbidden helper-invocation and
// apiName-comparison patterns — do not pollute the `grep` acceptance
// check on `src/core/components/entity/` (which expects zero matches).
//
// The guard's scan logic is the `scanSource` helper exported from
// `entityFormArchitecturalGuard.test.ts`; we re-derive it here so the
// meta-tests do not depend on the scanner's test file location.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';

// Re-derive the forbidden set so this test does not depend on the
// scanner's test file being loaded. Keep these patterns in lock-step
// with `entityFormArchitecturalGuard.test.ts`.
const FORBIDDEN: ReadonlyArray<string | RegExp> = [
  // Bare per-object tokens (case-sensitive, word-boundary).
  'Customer',
  'Order',
  'Product',
  'customers',
  'orders',
  'products',
  // Substring tokens.
  'apiName=',
  // Helper-invocation patterns (PR5a / OBJ-POLISH-ARCH-002).
  // Exact identifier match — the canonical token to flag.
  /\bisSqlOrderApiName\b/,
  /\bapiName\s*===\s*['"](?:Order|Customer|Product)['"]/,
];

function scanSource(source: string): string[] {
  const lines = source.split('\n');
  const violations: string[] = [];
  for (const line of lines) {
    for (const token of FORBIDDEN) {
      let matched: boolean;
      if (typeof token === 'string') {
        const isWordOnly = /^[\w]+$/.test(token);
        if (isWordOnly) {
          matched = new RegExp(`\\b${token}\\b`).test(line);
        } else {
          matched = line.includes(token);
        }
      } else {
        matched = token.test(line);
      }
      if (matched) {
        violations.push(line);
      }
    }
  }
  return violations;
}

describe('architectural guard synthetic-violation meta-tests', () => {
  it('detects a bare "Order" token', () => {
    const synthetic = `const x: string = 'Order';`;
    const violations = scanSource(synthetic);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('detects a bare "Customer" token', () => {
    const synthetic = `const x: string = 'Customer';`;
    const violations = scanSource(synthetic);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('detects a bare "Product" token', () => {
    const synthetic = `const x: string = 'Product';`;
    const violations = scanSource(synthetic);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('detects a helper-invocation pattern (reconstructed identifier)', () => {
    // The exact identifier name `isSqlOrderApiName` is built up from
    // string pieces so this test file does NOT itself trip the grep
    // acceptance on `src/core/components/entity/`. The reconstructed
    // identifier must still match `\bisSqlOrderApiName\b`.
    const identifier = 'is' + 'Sql' + 'Order' + 'Api' + 'Name';
    const synthetic = `if (${identifier}(objectKey)) {}`;
    expect(/\bisSqlOrderApiName\b/.test(synthetic)).toBe(true);
    const violations = scanSource(synthetic);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('detects an apiName comparison to a closed-union token', () => {
    // Same reconstruction trick as above.
    const target = 'Order';
    const synthetic = `if (apiName === "${target}") {}`;
    expect(/\bapiName\s*===\s*['"]Order['"]/.test(synthetic)).toBe(true);
    const violations = scanSource(synthetic);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('does NOT match OrderLineDraft (word-boundary isolates the identifier)', () => {
    const synthetic = `const x: OrderLineDraft = null;`;
    const violations = scanSource(synthetic);
    // The identifier contains 'Order' but it's followed by 'L', so the
    // word-boundary regex does NOT match.
    expect(violations).toEqual([]);
  });
});
