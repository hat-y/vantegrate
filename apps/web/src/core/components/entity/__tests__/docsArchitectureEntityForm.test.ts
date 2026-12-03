import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// ---------------------------------------------------------------------------
// REQ-GEN-013: docs/architecture/entity-form.md SHALL exist and contain the
// four prescribed sections: Metadata ownership, Component boundaries,
// Extension seam, Governance policy.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const DOC_PATH = resolve(REPO_ROOT, 'docs', 'architecture', 'entity-form.md');

describe('docs/architecture/entity-form.md (REQ-GEN-013)', () => {
  function readDoc(): string {
    return readFileSync(DOC_PATH, 'utf-8');
  }

  it('file exists at the prescribed path', () => {
    expect(() => readDoc()).not.toThrow();
  });

  it('contains section: Metadata ownership', () => {
    expect(readDoc()).toContain('Metadata ownership');
  });

  it('contains section: Component boundaries', () => {
    expect(readDoc()).toContain('Component boundaries');
  });

  it('contains section: Extension seam', () => {
    expect(readDoc()).toContain('Extension seam');
  });

  it('contains section: Governance policy', () => {
    expect(readDoc()).toContain('Governance policy');
  });
});
