// @vitest-environment node
// ---------------------------------------------------------------------------
// buildUpstreamUrl.qAndCursor.test.ts — confirms the BFF proxy passes
// through the new query params added by PR3a (and PR2b) without
// modification. The BFF is a pass-through (see src/app/api/objects/_shared.ts
// buildUpstreamUrl); this test pins that contract.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { buildUpstreamUrl } from '../_shared';

function makeReq(url: string): NextRequest {
  return new NextRequest(url);
}

describe('buildUpstreamUrl — pass-through of new PR3a + PR2b query params', () => {
  it('forwards ?limit verbatim to the upstream URL', () => {
    const req = makeReq('http://localhost:3000/api/objects/Order/records?limit=50');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toContain('limit=50');
  });

  it('forwards ?cursor verbatim', () => {
    const req = makeReq('http://localhost:3000/api/objects/Order/records?cursor=eyJ2Ijox');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toContain('cursor=eyJ2Ijox');
  });

  it('forwards ?legacy=offset verbatim', () => {
    const req = makeReq('http://localhost:3000/api/objects/Order/records?legacy=offset');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toContain('legacy=offset');
  });

  it('forwards ?q=acme verbatim', () => {
    const req = makeReq('http://localhost:3000/api/objects/Order/records?q=acme');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toContain('q=acme');
  });

  it('forwards all five params together (limit + cursor + legacy + q + sort)', () => {
    const req = makeReq(
      'http://localhost:3000/api/objects/Order/records?limit=50&cursor=eyJ2Ijox&legacy=offset&q=acme&sort=-Name',
    );
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toContain('limit=50');
    expect(out).toContain('cursor=eyJ2Ijox');
    expect(out).toContain('legacy=offset');
    expect(out).toContain('q=acme');
    expect(out).toContain('sort=-Name');
  });

  it('preserves the path segments (records, schema, etc.)', () => {
    const req = makeReq('http://localhost:3000/api/objects/Order/records?limit=10');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/objects');
    expect(out).toMatch(/\/api\/v1\/objects\/Order\/records/);
  });

  it('works under /api/admin/custom-objects too (admin path)', () => {
    const req = makeReq('http://localhost:3000/api/admin/custom-objects/Order/records?q=acme');
    const out = buildUpstreamUrl(req, ['Order', 'records'], '/api/v1/admin/custom-objects');
    expect(out).toContain('/api/v1/admin/custom-objects/Order/records');
    expect(out).toContain('q=acme');
  });
});
