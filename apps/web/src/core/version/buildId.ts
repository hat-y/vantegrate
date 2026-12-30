import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let known: string | null | undefined;

/** The build this server runs; `null` when it cannot be known (`next dev`). */
export function buildId(): string | null {
  if (process.env.NODE_ENV !== 'production') return null;
  if (known === undefined) {
    try {
      known = readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim() || null;
    } catch {
      known = null;
    }
  }
  return known;
}
