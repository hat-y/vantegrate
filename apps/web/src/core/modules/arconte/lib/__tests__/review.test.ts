import { describe, expect, it } from 'vitest';
import { makeDoc } from '../../components/__tests__/kit';
import {
  changedFields,
  patchPayload,
  reconcile,
  reconciliationOf,
  savedFieldMessages,
  linesFromDoc,
} from '../review';

describe('reconciliation', () => {
  it('uses the API tolerance: one peso or 0.05 % of the total, whichever is larger', () => {
    const at = (total: number) => reconcile({ net: 1000, nonTaxed: null, vat: 210, other: null, total });
    expect(at(1210).bad).toBe(false);
    expect(at(1211).bad).toBe(false);
    expect(at(1212).bad).toBe(true);
    // 0.05 % of 2.000.000 is 1.000.
    const big = (total: number) => reconcile({ net: 1_800_000, nonTaxed: null, vat: 189_000, other: null, total });
    expect(big(1_989_000 + 900).bad).toBe(false);
    expect(big(1_989_000 + 1_100).bad).toBe(true);
  });

  it('has nothing to add up when the document does not break its amounts down', () => {
    const r = reconcile({ net: null, nonTaxed: null, vat: 210, other: null, total: 5000 });
    expect(r.applies).toBe(false);
    expect(r.bad).toBe(false);
    expect(reconcile({ net: 1, nonTaxed: null, vat: null, other: null, total: null }).difference).toBeNull();
  });

  it('is computed from what is typed, not from the saved document', () => {
    const doc = makeDoc();
    expect(reconciliationOf(doc, {}).bad).toBe(false);
    expect(reconciliationOf(doc, { totalAmount: '5.000,00' }).bad).toBe(true);
  });
});

describe('what a save sends', () => {
  it('only the changed fields, as ISO dates and decimal text, null for a cleared one', () => {
    const doc = makeDoc();
    const draft = {
      issueDate: '03/07/2026',
      totalAmount: '1.210,50',
      netAmount: '1.000,00',
      paymentTerms: '',
      supplierForeign: 'true',
      letter: ' B ',
    };
    expect(changedFields(doc, draft).sort()).toEqual(['issueDate', 'letter', 'supplierForeign', 'totalAmount']);
    expect(patchPayload(doc, draft, null, linesFromDoc(doc))).toEqual({
      issueDate: '2026-07-03',
      totalAmount: '1210.50',
      supplierForeign: true,
      letter: 'B',
    });
    expect(patchPayload(doc, { dueDate: '' }, null, [])).toEqual({ dueDate: null });
  });

  it('sends nothing for lines that were not changed', () => {
    const doc = makeDoc({ lines: [{ lineNumber: 1, description: 'Flete', quantity: '1.0000', amount: '10.00' }] });
    const saved = linesFromDoc(doc);
    expect(patchPayload(doc, {}, saved.map((l) => ({ ...l })), saved)).toEqual({});
    expect(patchPayload(doc, {}, [{ ...saved[0], amount: '11,00' }], saved)).toEqual({
      lines: [{ code: null, description: 'Flete', quantity: '1.0000', unit: null, unitPrice: null, vatRate: null, amount: '11.00' }],
    });
  });
});

describe('messages by field', () => {
  it('points REQUIRED at each empty required field and drops the fields edited since the validation', () => {
    const doc = makeDoc({ supplierName: undefined, documentNumber: undefined });
    const checks = [{ code: 'REQUIRED', severity: 'ERROR', message: 'No se pudo leer: Proveedor, Número.' }, { code: 'CAE', severity: 'WARN', message: 'Se leyeron 10 dígitos y debería tener 14.', field: 'cae' }] as never[];
    const all = savedFieldMessages(doc, checks, new Set());
    expect(Object.keys(all).sort()).toEqual(['cae', 'documentNumber', 'supplierName']);
    expect(all.supplierName).toEqual({ level: 'error', text: 'Dato obligatorio sin completar.' });
    expect(all.cae.level).toBe('warn');
    expect(Object.keys(savedFieldMessages(doc, checks, new Set(['supplierName', 'cae']))).sort()).toEqual(['documentNumber']);
  });

  it('does not ask a foreign supplier for a CUIT', () => {
    const doc = makeDoc({ supplierForeign: true, supplierTaxId: undefined });
    const checks = [{ code: 'REQUIRED', severity: 'ERROR', message: 'x' }] as never[];
    expect(savedFieldMessages(doc, checks, new Set()).supplierTaxId).toBeUndefined();
  });
});
