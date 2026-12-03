// @vitest-environment node
// ---------------------------------------------------------------------------
// page-routes.test.ts — T-011 smoke test confirming the three /sellium/*
// page files import EntityScreen and not their legacy Suspended* wrappers.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PAGE_FILES = [
  'src/app/(app)/sellium/customers/page.tsx',
  'src/app/(app)/sellium/orders/page.tsx',
  'src/app/(app)/sellium/products/page.tsx',
  'src/app/(app)/sellium/categories/page.tsx',
  'src/app/(app)/sellium/customers/[id]/page.tsx',
  'src/app/(app)/sellium/orders/[id]/page.tsx',
  'src/app/(app)/sellium/products/[id]/page.tsx',
  'src/app/(app)/sellium/categories/[id]/page.tsx',
];

const ROOT = resolve(import.meta.dirname ?? __dirname, '..', '..', '..', '..', '..');

describe('page routes (T-011)', () => {
  for (const relPath of PAGE_FILES) {
    it(`${relPath} imports EntityScreen and NOT Suspended*`, () => {
      const source = readFileSync(resolve(ROOT, relPath), 'utf-8');

      // Must import EntityScreen.
      expect(source).toMatch(/import\s+EntityScreen\s+from/);

      // Must NOT import any Suspended* wrapper.
      expect(source).not.toMatch(/import\s+\{?\s*Suspended(CustomerTable|OrdersTable|ProductGrid)/);
      expect(source).not.toMatch(/from\s+['"]@\/custom\/components\/Suspended(CustomerTable|OrdersTable|ProductGrid)/);
    });
  }
});
