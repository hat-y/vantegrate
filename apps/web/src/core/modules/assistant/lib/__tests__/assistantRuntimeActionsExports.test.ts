// @vitest-environment node
//
// Regression test for the Turbopack Server Action module-evaluation bug.
//
// A file that begins with `'use server'` is treated by Next 16 / Turbopack as a
// module whose ONLY public surface can be async Server Functions. The bundler
// walks every `export` and calls `registerServerReference(...)` on each name;
// type-only declarations and value re-exports are NOT erased before that walk,
// so when an exported name resolves to `undefined` at runtime (because the
// TypeScript compiler stripped the type) the chunk throws
// `ReferenceError: <name> is not defined`.
//
// This test inspects the source as text and proves the contract:
//   1. The file begins with `'use server'`.
//   2. The ONLY public exports are async functions (or non-async functions in
//      narrow cases — currently none here).
//   3. There are NO `export type { ... }` or `export interface` blocks.
//
// It is intentionally a static check against the source bytes, not against the
// transpiled module — the bug lives in the chunk that the bundler produces, so
// guarding the source is the only reliable contract.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ACTIONS_PATH = fileURLToPath(
  new URL('../assistantRuntimeActions.ts', import.meta.url),
);

/**
 * Strip line comments and block comments and string literals from TypeScript
 * source so the export walker doesn't trip over `export` mentioned in
 * comments or inside doc-strings. The module under test has no template
 * literals, so this approach is conservative and correct for our source.
 */
function stripCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      // Line comment — skip to EOL.
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      // Block comment — skip to */.
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch ?? '';
    i += 1;
  }
  return out;
}

/**
 * Walk the (comment/string-stripped) source and yield every `export ...`
 * declaration. We intentionally do not try to be a full TS parser — we only
 * need to enumerate the public export surface, which is small and stable.
 */
function collectExports(stripped: string): string[] {
  const exports: string[] = [];
  const re = /\bexport\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const start = match.index;
    // Capture up to the next newline OR up to a matching `;` / `}` (for
    // re-export blocks that span multiple lines). Newlines inside `{}` for
    // re-export blocks must be preserved.
    let end = start;
    let depth = 0;
    while (end < stripped.length) {
      const c = stripped[end];
      if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      } else if (depth === 0 && (c === ';' || c === '\n')) {
        break;
      }
      end += 1;
    }
    exports.push(stripped.slice(start, end).trim());
  }
  return exports;
}

describe("assistantRuntimeActions source contract ('use server' module)", () => {
  const source = readFileSync(ACTIONS_PATH, 'utf8');
  const stripped = stripCommentsAndStrings(source);
  const exportsList = collectExports(stripped);

  it('begins with the top-level \'use server\' directive', () => {
    // The first non-blank line of the file must be the directive.
    const firstNonBlank = source.split(/\r?\n/).find((line) => line.trim().length > 0);
    expect(firstNonBlank?.trim()).toMatch(/^['"]use server['"];?$/);
  });

  it('has zero non-function public exports (no interfaces, types, classes, consts, re-export blocks)', () => {
    // Every public export must be `export [async] function <name>(...)`.
    // Anything else — `export interface`, `export type`, `export class`,
    // `export const`, `export { ... }` — would be registered as a Server
    // Reference by Turbopack and throw at module evaluation.
    const offenders = exportsList.filter(
      (decl) => !/^export\s+(?:async\s+)?function\b/.test(decl),
    );
    expect(
      offenders,
      `expected every public export to be an async function; found:\n${offenders
        .map((o) => `  - ${o.split('\n')[0]}`)
        .join('\n')}`,
    ).toEqual([]);
  });

  it('does NOT contain a bottom `export type { ... }` re-export block', () => {
    // Belt-and-suspenders: explicitly forbid the re-export block that triggered
    // the original ReferenceError. We check both the stripped (parser-clean) and
    // raw forms so a comment cannot hide a violation.
    expect(/export\s+type\s*\{/.test(stripped)).toBe(false);
    expect(/^\s*export\s+type\s*\{/m.test(source)).toBe(false);
  });

  it('exposes the canonical Server Actions as the only public surface', () => {
    // Snapshot the names so a future drive-by addition forces an explicit
    // update to this list. If someone adds an `export type` again, this guard
    // catches it as soon as the new line lands.
    const exportedNames = exportsList
      .map((decl) => /^export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/.exec(decl)?.[1])
      .filter((name): name is string => typeof name === 'string');
    expect(exportedNames.sort()).toEqual(
      [
        'archiveAssistantRuntimeConfigAction',
        'chatTestAssistantRuntimeConfigAction',
        'chatTestRealAssistantRuntimeConfigAction',
        'duplicateAssistantRuntimeConfigAction',
        'listAssistantRuntimeConfigsAction',
        'patchAssistantRuntimeConfigAction',
        'previewAssistantRuntimeConfigAction',
        'publishAssistantRuntimeConfigAction',
        'saveChatAssistantAction',
      ].sort(),
    );
  });
});