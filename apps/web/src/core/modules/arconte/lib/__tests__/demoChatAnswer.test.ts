import { describe, expect, it } from 'vitest';
import { answerDemoChat } from '../demoChatAnswer';
import { SUPPLIERS } from '../purchasePrices';

describe('demo chat answers', () => {
  it('answers who charges the most for asado from the invoices', () => {
    const answer = answerDemoChat('¿Quién está más caro en el asado?');
    expect(answer).toContain(SUPPLIERS.austral.name);
    expect(answer).toContain('12.180');
    expect(answer).toContain(SUPPLIERS.litoral.name);
    expect(answer).toContain('10.970');
  });

  it('answers the widest gap and the potential savings', () => {
    expect(answerDemoChat('cuál es la mayor brecha')).toContain('Pollo entero');
    expect(answerDemoChat('cuánto ahorraríamos')).toContain('712.590');
  });
});
