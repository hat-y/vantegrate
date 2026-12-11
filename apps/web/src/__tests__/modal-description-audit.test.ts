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

/** Attributes of a JSX opening tag. `>` inside a string or a nested (), {} or [] does not close it. */
function jsxOpeningAttributes(source: string, openAt: number): string | null {
  let i = openAt + 1;
  while (i < source.length && /[A-Za-z0-9.]/.test(source.charAt(i))) i += 1;
  const attrsAt = i;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let quote: '"' | "'" | '`' | null = null;
  while (i < source.length) {
    const c = source.charAt(i);
    if (quote) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      i += 1;
      continue;
    }
    if (c === '{') brace += 1;
    else if (c === '}') brace = Math.max(0, brace - 1);
    else if (c === '(') paren += 1;
    else if (c === ')') paren = Math.max(0, paren - 1);
    else if (c === '[') bracket += 1;
    else if (c === ']') bracket = Math.max(0, bracket - 1);
    else if (c === '>' && brace === 0 && paren === 0 && bracket === 0) {
      const end = source[i - 1] === '/' ? i - 1 : i;
      return source.slice(attrsAt, end);
    }
    i += 1;
  }
  return null;
}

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

      // The opening tag runs until a `>` that is not inside a string, (), {} or [].
      // An arrow (`=>`) or a comparison inside a prop is not the end of the tag.
      const openRe = /<(EntityFormModal|Modal|ConfirmDialog)\b/g;
      let m: RegExpExecArray | null;
      while ((m = openRe.exec(text)) !== null) {
        const attrs = jsxOpeningAttributes(text, m.index);
        if (attrs == null || !/\bdescription\s*=/.test(attrs)) {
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

  it('keeps a description that comes after an arrow function', () => {
    const source = `<Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Contactos bloqueados"
        description="No entran mensajes."
      >`;
    const attrs = jsxOpeningAttributes(source, source.indexOf('<Modal'));
    expect(attrs).toMatch(/\bdescription\s*=/);
  });

  it('still flags an opening tag that has no description', () => {
    const source = `<Modal open onClose={() => setOpen(false)} title="t">x</Modal>`;
    const attrs = jsxOpeningAttributes(source, 0);
    expect(attrs != null && /\bdescription\s*=/.test(attrs)).toBe(false);
  });
});
