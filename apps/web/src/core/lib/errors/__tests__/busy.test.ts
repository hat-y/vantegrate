import { describe, expect, it } from 'vitest';
import { answerLost, BackendError, errorText } from '../userError';
import { adaptProblemResponse } from '@/core/lib/backend/problem';

const BUSY = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';

describe('503 BUSY', () => {
  it('is said whole, in the screens and through the BFF', async () => {
    expect(errorText({ status: 503, code: 'BUSY', detail: BUSY })).toBe(BUSY);
    const res = await adaptProblemResponse(
      new Response(JSON.stringify({ status: 503, code: 'BUSY', detail: BUSY }), {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    expect(await res.json()).toMatchObject({ code: 'BUSY', message: BUSY });
  });

  it('is a clear refusal: nothing was lost on the way', () => {
    expect(answerLost(new BackendError(503, { code: 'BUSY', detail: BUSY }))).toBe(false);
    expect(answerLost({ status: 503, code: 'BUSY' })).toBe(false);
    expect(answerLost(new BackendError(503))).toBe(true);
  });
});
