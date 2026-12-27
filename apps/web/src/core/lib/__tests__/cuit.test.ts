import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cuitFault, cuitProblem } from '../cuit';

const VECTORS = join(__dirname, '../../../../../../backend/tests/fixtures/cuit_vectors.json');

describe('CUIT', () => {
  it('fails for the same reason as in the backend', () => {
    const vectors = JSON.parse(readFileSync(VECTORS, 'utf-8')) as { taxId: string; fault: string | null }[];
    expect(vectors.length).toBeGreaterThan(5);
    for (const { taxId, ...expected } of vectors) {
      expect({ taxId, ...(cuitFault(taxId) ?? { fault: null }) }).toEqual({ taxId, ...expected });
    }
  });

  it('says what is wrong with it', () => {
    expect(cuitProblem('30-36151743-8')).toBeNull();
    expect(cuitProblem('30-36151743-1')).toBe('CUIT inválido: revisá los dígitos en la factura.');
    expect(cuitProblem('30-7123456-7')).toBe('CUIT inválido: tiene 10 dígitos y son 11.');
    expect(cuitProblem('30-00000004-0')).toBe('CUIT inválido: revisá los dígitos en la factura.');
  });
});
