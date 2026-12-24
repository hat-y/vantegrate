// @vitest-environment node
// The API names the device of a session from the browser's User-Agent: only login and refresh send it.
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { calls, json, loginBody, req } from './helpers';
import { POST as login } from '../login/route';
import { POST as refresh } from '../refresh/route';
import { POST as logout } from '../logout/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
async function start() {
  stub = await startStubBackend((r) => json(200, r.url === '/api/v1/auth/me' ? { user: {} } : loginBody('a', 'r')));
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/129.0 Safari/537.36';
const headers = { 'user-agent': UA };

describe('User-Agent', () => {
  it('goes with the login, and with no other call of that request', async () => {
    await start();
    await login(req('/api/auth/login', { method: 'POST', body: { email: 'a@b.co', password: 'pw' }, headers }) as never);
    expect(calls(stub.requests, '/api/v1/auth/login')[0].headers['user-agent']).toBe(UA);
    expect(calls(stub.requests, '/api/v1/auth/me')[0].headers['user-agent']).not.toBe(UA);
  });

  it('goes with the refresh', async () => {
    await start();
    await refresh(req('/api/auth/refresh', { method: 'POST', cookie: 'vantegrate_refresh=ua-refresh', headers }));
    expect(calls(stub.requests, '/api/v1/auth/refresh')[0].headers['user-agent']).toBe(UA);
  });

  it('does not go with the logout', async () => {
    await start();
    await logout(req('/api/auth/logout', { method: 'POST', cookie: 'vantegrate_refresh=x', headers }));
    expect(calls(stub.requests, '/api/v1/auth/logout')[0].headers['user-agent']).not.toBe(UA);
  });
});
