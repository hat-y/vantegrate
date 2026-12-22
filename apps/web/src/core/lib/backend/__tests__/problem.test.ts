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
      message: 'Revisá los datos ingresados.',
      code: 'ORDER_NOT_DRAFT',
      status: 422,
      statusCode: 422,
      error: 'Revisá los datos ingresados.',
    });
    expect(body).not.toHaveProperty('title');
  });

  it('keeps extension members such as field errors (never traceId or instance)', async () => {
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
    expect(body.errors).toEqual([{ pointer: '/data/name', detail: 'este campo es obligatorio' }]);
    expect(body).not.toHaveProperty('traceId');
    expect(body).not.toHaveProperty('instance');
    expect(body.message).toBe('Revisá los datos ingresados.');
  });

  it('falls back to Spanish copy (never the English title) when detail is missing', async () => {
    const out = await adaptProblemResponse(problem({ title: 'Conflict' }, 409));
    const body = await out.json();
    expect(body.message).toBe(
      'La acción entra en conflicto con el estado actual. Recargá e intentá de nuevo.',
    );
    expect(body.statusCode).toBe(409);
  });

  it.each([
    [400, 'Bad Request'],
    [401, 'Unauthorized'],
    [403, 'Forbidden'],
    [404, 'Not Found'],
    [405, 'Method Not Allowed'],
    [409, 'Conflict'],
    [412, 'Precondition Failed'],
    [422, 'Unprocessable Entity'],
    [429, 'Too Many Requests'],
    [500, 'Internal Server Error'],
    [502, 'Bad Gateway'],
    [503, 'Service Unavailable'],
    [504, 'Gateway Timeout'],
    [418, "I'm a teapot"],
  ])('status %i without detail yields Spanish copy, not the title %s', async (status, title) => {
    const body = await (await adaptProblemResponse(problem({ title, status }, status))).json();
    expect(body.message).not.toBe(title);
    expect(body.message).toMatch(/[áéíóúñ]/);
    expect(body.message.endsWith('.')).toBe(true);
  });

  it('prefers the Spanish copy of the code over the status when detail is missing', async () => {
    const body = await (
      await adaptProblemResponse(problem({ title: 'Not Found', code: 'RECORD_NOT_FOUND' }, 404))
    ).json();
    expect(body.message).toBe('No se encontró el registro solicitado.');
  });

  it('uses the generic Spanish copy for an unmapped status and a missing title', async () => {
    const body = await (await adaptProblemResponse(problem({}, 418))).json();
    expect(body.message).toBe('Ocurrió un error. Intentá de nuevo.');
  });

  it('keeps the backend detail when present, even with a known code', async () => {
    const body = await (
      await adaptProblemResponse(
        problem({ title: 'Not Found', detail: 'El registro está archivado.', code: 'RECORD_NOT_FOUND' }, 404),
      )
    ).json();
    expect(body.message).toBe('El registro está archivado.');
  });

  it('accepts a content type with parameters', async () => {
    const res = new Response(JSON.stringify({ title: 'T', detail: 'El dato no es válido.' }), {
      status: 400,
      headers: { 'content-type': 'application/problem+json; charset=utf-8' },
    });
    expect((await (await adaptProblemResponse(res)).json()).message).toBe('El dato no es válido.');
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

  it('rewrites a problem content type with an unparsable body', async () => {
    const res = new Response('<html>', {
      status: 502,
      headers: { 'content-type': 'application/problem+json' },
    });
    const out = await adaptProblemResponse(res);
    expect(out.status).toBe(502);
    expect(await out.text()).not.toContain('<html>');
  });
});

describe('adaptProblemResponse never relays internal text', () => {
  it('replaces an unsafe detail and drops title, instance and traceId', async () => {
    const out = await adaptProblemResponse(
      problem(
        {
          title: 'Internal Server Error',
          status: 500,
          detail: 'n8n returned HTTP 500',
          code: 'INTERNAL_ERROR',
          instance: '/api/v1/x',
          traceId: 't-1',
        },
        500,
      ),
    );
    const copy = 'Ocurrió un error en el servidor. Intentá de nuevo.';
    expect(await out.json()).toEqual({
      status: 500,
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: copy,
      error: copy,
      detail: copy,
    });
  });

  it.each([
    ['text/plain', 500, 'thread panicked at src/main.rs'],
    ['text/html', 502, '<html>nginx 127.0.0.1:3001</html>'],
    ['application/json', 500, '{"message":"relation \\"x\\" does not exist"}'],
    ['text/plain', 415, 'Expected request with `Content-Type: application/json`'],
  ])('rewrites a %s %i answer that is not a problem', async (type, status, text) => {
    const out = await adaptProblemResponse(
      new Response(text, { status, headers: { 'content-type': type } }),
    );
    expect(out.status).toBe(status);
    expect(out.headers.get('content-type')).toBe('application/json');
    const body = await out.json();
    expect(body.statusCode).toBe(status);
    expect(body.error).toBe(body.message);
    expect(body.message).toMatch(/[áéíóúñ]/);
    expect(JSON.stringify(body)).not.toMatch(/panicked|nginx|relation|Content-Type/);
  });
});
