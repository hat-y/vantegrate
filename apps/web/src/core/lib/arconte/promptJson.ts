/**
 * `extractFirstJson` — finds a JSON value embedded in free-form prompt text.
 *
 * Used by the Arconte "Estructura esperada" preview so the schema reflects the
 * operator's instruction live (instead of being a static preset constant).
 *
 * Strategy, in order:
 *   1. Look for a markdown code fence (` ``` ` or ` ```json `) and try to
 *      parse its content. Operators tend to paste prompts with the example
 *      JSON inside a fence.
 *   2. Scan the prose for the first balanced `{...}` or `[...]` value. The
 *      scanner respects string literals — braces inside JSON strings are not
 *      counted toward nesting depth — and honors backslash escapes.
 *   3. Each candidate is fed to `JSON.parse`. If parsing fails, we move on to
 *      the next candidate.
 *
 * Returns the parsed value (object / array / primitive) on success, or `null`
 * if no valid JSON is found. Pure function, no side effects, no I/O.
 */

const FENCE_PATTERN = /```(?:json)?\s*\n?([\s\S]*?)\n?```/;

function tryParse(slice: string): unknown {
  try {
    return JSON.parse(slice);
  } catch {
    return undefined;
  }
}

/**
 * Scan from `start` (which must point at `{` or `[`) and return the substring
 * up to and including the matching closing bracket, or `null` if the brackets
 * never balance.
 */
function scanBalanced(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{' || ch === '[') {
      depth++;
      continue;
    }

    if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
      if (depth < 0) {
        return null;
      }
    }
  }

  return null;
}

export function extractFirstJson(text: string): unknown | null {
  if (!text) return null;

  // 1. Try fenced code blocks first.
  const fenced = text.match(FENCE_PATTERN);
  if (fenced) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed !== undefined) return parsed;
  }

  // 2. Walk the text looking for the first balanced JSON value.
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') continue;

    const slice = scanBalanced(text, i);
    if (slice === null) continue;

    const parsed = tryParse(slice);
    if (parsed !== undefined) return parsed;
  }

  return null;
}
