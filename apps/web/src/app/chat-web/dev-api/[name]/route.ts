/**
 * `next dev` only (next.config.ts rewrites the public chat API here): there is no Caddy to send it
 * to the API, and the API must get the company's Host and the visitor's address. In production it
 * answers 404.
 */
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { CHAT_API_PATHS } from '@/core/security/chatWeb';

const RELAYED = ['content-type', 'idempotency-key'];

async function relay(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const path = `/api/chat/${(await params).name}`;
  if (process.env.NODE_ENV !== 'development' || !CHAT_API_PATHS.includes(path)) {
    return new Response(null, { status: 404 });
  }
  const headers: Record<string, string> = {};
  for (const name of RELAYED) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }
  const upstream = await backendFetch(req, `${path}${new URL(req.url).search}`, {
    method: req.method,
    headers,
    body: req.method === 'POST' ? await req.text() : undefined,
  });
  const answer = new Headers();
  for (const name of ['content-type', 'cache-control', 'retry-after']) {
    const value = upstream.headers.get(name);
    if (value) answer.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: answer });
}

export { relay as GET, relay as POST };
