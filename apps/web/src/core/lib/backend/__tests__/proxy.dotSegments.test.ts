// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { proxyToBackend } from '../proxy';
import { startStubBackend } from './stubServer';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

// Every catch-all BFF (core, arconte, admin custom-objects, objects) ends in proxyToBackend. A dot
// segment survives encodeURIComponent and URL resolution would collapse it, so a path authorized
// for one backend route could land on another. The proxy refuses such paths before any request.
describe('proxyToBackend: dot segments', () => {
  it.each([
    '/api/v1/admin/custom-objects/../../v1/objects/Customer/records',
    '/api/v1/objects/Customer/views/./records',
    '/api/v1/arconte/..',
  ])('refuses %s with 400 and calls nothing upstream', async (path) => {
    stub = await startStubBackend(() => ({ status: 200, body: '{}' }));
    process.env.BACK_URL = stub.url;
    const res = await proxyToBackend({
      source: new Request('http://localhost:3000/api/x', { headers: { cookie: 'vantegrate_session=s' } }),
      path,
      method: 'GET',
      cookieHeader: 'vantegrate_session=s',
    });
    expect(res.status).toBe(400);
    expect(stub.requests).toHaveLength(0);
  });

  it('a normal path still goes through', async () => {
    stub = await startStubBackend(() => ({ status: 200, body: '{"ok":true}' }));
    process.env.BACK_URL = stub.url;
    const res = await proxyToBackend({
      source: new Request('http://localhost:3000/api/x', { headers: { cookie: 'vantegrate_session=s' } }),
      path: '/api/v1/objects/Customer/records',
      method: 'GET',
      cookieHeader: 'vantegrate_session=s',
    });
    expect(res.status).toBe(200);
    expect(stub.requests.map((r) => r.url)).toEqual(['/api/v1/objects/Customer/records']);
  });
});
