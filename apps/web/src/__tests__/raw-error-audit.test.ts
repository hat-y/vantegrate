import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');

/** Lines that read a message to classify it, to log it, or once the translator has produced it. */
const REVIEWED = new Set([
  "core/types/customObjects.ts: /unknown sort key/i.test(e.message ?? ''));",
  "core/lib/filterLogic.ts: const code = err instanceof Error ? err.message.split(':')[0]?.trim() ?? '' : '';",
  "core/lib/backServerFetch.ts: return [e?.name, e?.cause?.code, e?.message].filter(Boolean).join(' ');",
  "core/hooks/useViewPreferences.ts: return { statusCode: err.status, code: err.code ?? 'INTERNAL_ERROR', message: err.message };",
  'core/modules/assistant/lib/assistantRuntimeClient.ts: err.message,',
  'core/modules/vantios/useVantiosChat.ts: ? { code: String(err.status), message: err.message, retryable: false }',
  'app/login/page.tsx: {error.message}',
  'core/lib/errors/userError.ts: const { userSafe, message, code } = err as { userSafe?: unknown; message?: unknown; code?: unknown };',
]);

const RULES = [
  /\b(?:err|error|e|ex|cause|reason|failure|(?:\w+\.)+error)\)?\??\.message\b/,
  /\bas (?:Error|\w*Error)\)\??\.message\b/,
  /\bString\((?:err|error|e|ex|cause|reason)\)/,
  /\{[^}]*\bmessage\b[^}]*\}\s*=\s*(?:err|error|e|ex|cause|reason)\b/,
  /[`'"][^`'"]*\bHTTP \$\{/,
  /backend returned/,
];

function findRawErrors(source: string): string[] {
  return source.split('\n').flatMap((line) => {
    const code = line.replace(/^\s*(?:\/\/|\/?\*).*$/, '');
    if (/console\.(?:error|warn)\(/.test(code)) return [];
    return RULES.some((pattern) => pattern.test(code)) ? [line.trim()] : [];
  });
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('no screen or route shows a raw error', () => {
  it.each([
    ['{query.error.message}', 1],
    ["toast({ title: err instanceof Error ? err.message : 'x' })", 1],
    ['return Response.json({ error: (err as Error).message })', 1],
    ['<p>{(query.error as Error).message}</p>', 1],
    ['setMessage(String(err))', 1],
    ['const { message } = err as Error;', 1],
    ['throw new Error(`HTTP ${res.status}`)', 1],
    ["userMessage(err, 'No se pudo guardar.')", 0],
    ["console.error('[x]', err.message)", 0],
    ['<p>{state.message}</p>', 0],
  ])('reads %s', (line, hits) => {
    expect(findRawErrors(line)).toHaveLength(hits);
  });

  it('goes through core/lib/errors/userError everywhere', () => {
    const found = sources(SRC).flatMap((path) => {
      const name = relative(SRC, path);
      return findRawErrors(readFileSync(path, 'utf8'))
        .map((line) => `${name}: ${line}`)
        .filter((hit) => !REVIEWED.has(hit));
    });
    expect(found).toEqual([]);
  });
});
