// @vitest-environment node
// ---------------------------------------------------------------------------
// docsArchitectureDynamicNavigation.test.ts — asserts the architecture doc
// exists and contains the four required section headings (REQ-DYN-011).
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const DOC_PATH = path.resolve(
  __dirname,
  '../../../docs/architecture/dynamic-navigation.md',
);

describe('docs/architecture/dynamic-navigation.md (REQ-DYN-011)', () => {
  it('file exists', () => {
    expect(fs.existsSync(DOC_PATH)).toBe(true);
  });

  it('contains section: Metadata Ownership', () => {
    const content = fs.readFileSync(DOC_PATH, 'utf-8');
    expect(content).toMatch(/Metadata Ownership/);
  });

  it('contains section: Merge Seam', () => {
    const content = fs.readFileSync(DOC_PATH, 'utf-8');
    expect(content).toMatch(/Merge Seam/);
  });

  it('contains section: Route Resolution', () => {
    const content = fs.readFileSync(DOC_PATH, 'utf-8');
    expect(content).toMatch(/Route Resolution/);
  });

  it('contains section: Cache Strategy', () => {
    const content = fs.readFileSync(DOC_PATH, 'utf-8');
    expect(content).toMatch(/Cache Strategy/);
  });
});
