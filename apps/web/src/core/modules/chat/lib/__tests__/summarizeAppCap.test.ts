import { describe, expect, it } from 'vitest';
import { errorText } from '@/core/lib/errors/userError';
import { ChatApiError } from '../chatApi';
import { summarizeErrorMessage } from '../chatMessages';

const COPY = 'Se llegó al tope de inteligencia artificial de esta aplicación. Vuelve a funcionar el mes que viene.';

describe('a call stopped by the cap of an application (429 AI_APP_CAP_REACHED)', () => {
  it('has its own text where the server text is not available, never «demasiados intentos»', () => {
    expect(summarizeErrorMessage(new ChatApiError(429, 'AI_APP_CAP_REACHED', 'AI_APP_CAP_REACHED'))).toBe(COPY);
    expect(errorText({ status: 429, code: 'AI_APP_CAP_REACHED' })).toBe(COPY);
  });

  it('shows the Spanish text of the server where the answer carries it', () => {
    const detail = 'Sellium llegó a su tope de este mes. Vuelve el 1 de enero.';
    expect(errorText({ status: 429, code: 'AI_APP_CAP_REACHED', detail })).toBe(detail);
  });
});
