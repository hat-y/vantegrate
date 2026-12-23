import { createViolationLog, parseViolations } from '@/core/security/cspReport';

/** POST /api/csp-report: public, no session. Always 204, or 413 when the body is too big. */
export const dynamic = 'force-dynamic';

const MAX_BYTES = 16 * 1024;
const log = createViolationLog();

/** The body as text, or null as soon as it passes the limit, whatever Content-Length said. */
async function readLimited(req: Request): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function POST(req: Request): Promise<Response> {
  let text: string | null;
  try {
    text = await readLimited(req);
  } catch {
    text = '';
  }
  if (text === null) return new Response(null, { status: 413 });
  parseViolations(text).forEach(log);
  return new Response(null, { status: 204 });
}
