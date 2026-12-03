// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DETAIL_PAGES = [
  ['src/app/(app)/sellium/customers/[id]/page.tsx', 'Customer', 'customers'],
  ['src/app/(app)/sellium/orders/[id]/page.tsx', 'Order', 'orders'],
  ['src/app/(app)/sellium/products/[id]/page.tsx', 'Product', 'products'],
  ['src/app/(app)/sellium/categories/[id]/page.tsx', 'Category', 'categories'],
] as const;

const ROOT = resolve(import.meta.dirname ?? __dirname, '..', '..', '..', '..', '..');

describe('detail routes', () => {
  for (const [relPath, objectKey, slug] of DETAIL_PAGES) {
    it(`${relPath} wires recordId to EntityScreen for ${objectKey}`, () => {
      const source = readFileSync(resolve(ROOT, relPath), 'utf-8');
      expect(source).toMatch(/import\s+EntityScreen\s+from/);
      expect(source).toMatch(/params:\s*Promise<\s*\{\s*id:\s*string\s*\}\s*>/);
      expect(source).toMatch(/await\s+params/);
      expect(source).toMatch(/recordId=\{id\}/);
      expect(source).toMatch(new RegExp(`objectKey=["']${objectKey}["']`));
      expect(source).toMatch(new RegExp(`slug=["']${slug}["']`));
    });
  }
});
