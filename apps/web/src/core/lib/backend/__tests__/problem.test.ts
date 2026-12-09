import { describe, expect, it } from 'vitest';
import { adaptProblemResponse } from '../problem';

function problem(body: unknown, status = 422): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}

describe('adaptProblemResponse', () => {
  it('maps detail to message and keeps code, status, title', async () => {
    const out = await adaptProblemResponse(
      problem({
        type: 'about:blank',
        title: 'Unprocessable Entity',
        status: 422,
        detail: 'Order is not draft',
        code: 'ORDER_NOT_DRAFT',
      }),
    );
    expect(out.status).toBe(422);
    expect(out.headers.get('content-type')).toBe('application/json');
    const body = await out.json();
    expect(body).toMatchObject({
      message: 'Order is not draft',
      code: 'ORDER_NOT_DRAFT',
      status: 422,
      statusCode: 422,
      title: 'Unprocessable Entity',
      error: 'Unprocessable Entity',
    });
  });

  it('keeps extension members such as field errors and traceId', async () => {
    const errors = [{ pointer: '/data/name', detail: 'required' }];
    const out = await adaptProblemResponse(
      problem({
        title: 'Bad Request',
        status: 400,
        detail: 'Validation failed',
        code: 'VALIDATION_ERROR',
        traceId: 't-1',
        instance: '/api/v1/x',
        errors,
      }, 400),
    );
    const body = await out.json();
    expect(body.errors).toEqual(errors);
    expect(body.traceId).toBe('t-1');
    expect(body.instance).toBe('/api/v1/x');
    expect(body.message).toBe('Validation failed');
  });

  it('falls back to the title when detail is missing and to the HTTP status when status is missing', async () => {
    const out = await adaptProblemResponse(problem({ title: 'Conflict' }, 409));
    const body = await out.json();
    expect(body.message).toBe('Conflict');
    expect(body.statusCode).toBe(409);
  });

  it('accepts a content type with parameters', async () => {
    const res = new Response(JSON.stringify({ title: 'T', detail: 'D' }), {
      status: 400,
      headers: { 'content-type': 'application/problem+json; charset=utf-8' },
    });
    expect((await (await adaptProblemResponse(res)).json()).message).toBe('D');
  });

  it('keeps ETag and other headers of the problem response', async () => {
    const res = new Response(JSON.stringify({ title: 'Precondition Failed', detail: 'stale' }), {
      status: 412,
      headers: { 'content-type': 'application/problem+json', etag: '"v2"' },
    });
    const out = await adaptProblemResponse(res);
    expect(out.status).toBe(412);
    expect(out.headers.get('etag')).toBe('"v2"');
  });

  it('passes a plain JSON response through unchanged', async () => {
    const original = new Response('{"message":"x","detail":"keep"}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const out = await adaptProblemResponse(original);
    expect(out).toBe(original);
    expect(await out.text()).toBe('{"message":"x","detail":"keep"}');
  });

  it('passes a legacy TS error envelope through unchanged', async () => {
    const body = '{"statusCode":404,"error":"Not Found","message":"nope","code":"X"}';
    const original = new Response(body, {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
    const out = await adaptProblemResponse(original);
    expect(out).toBe(original);
  });

  it('passes a 204 through unchanged', async () => {
    const original = new Response(null, { status: 204 });
    expect(await adaptProblemResponse(original)).toBe(original);
  });

  it('does not crash on a problem content type with an unparsable body', async () => {
    const res = new Response('<html>', {
      status: 502,
      headers: { 'content-type': 'application/problem+json' },
    });
    const out = await adaptProblemResponse(res);
    expect(out.status).toBe(502);
    expect(await out.text()).toBe('<html>');
  });
});
