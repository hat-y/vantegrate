// @vitest-environment node
// S32: the relay of the public chat API exists for `next dev` alone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/chat-web/dev-api/[name]/route';

const backend = vi.fn(async (..._args: unknown[]) => new Response('{}', { status: 202 }));
vi.mock('@/core/lib/backend/backendFetch', () => ({ backendFetch: (...args: unknown[]) => backend(...args) }));

const params = (name: string) => ({ params: Promise.resolve({ name }) });
afterEach(() => {
  vi.unstubAllEnvs();
  backend.mockClear();
});

describe('dev relay of the chat API', () => {
  it('answers 404 in production and to any other name, without asking the API', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await GET(new Request('http://a.test/chat-web/dev-api/messages'), params('messages'))).status).toBe(404);
    vi.stubEnv('NODE_ENV', 'development');
    expect((await GET(new Request('http://a.test/chat-web/dev-api/blocked'), params('blocked'))).status).toBe(404);
    expect(backend).not.toHaveBeenCalled();
  });

  it('relays the send with its Idempotency-Key and no cookie in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const req = new Request('http://a.test/chat-web/dev-api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k1', cookie: 'vantegrate_session=s' },
      body: '{"a":1}',
    });
    expect((await POST(req, params('send'))).status).toBe(202);
    expect(backend).toHaveBeenCalledWith(req, '/api/chat/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k1' },
      body: '{"a":1}',
    });
  });
});
