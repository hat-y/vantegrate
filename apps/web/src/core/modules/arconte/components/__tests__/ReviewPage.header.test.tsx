// @vitest-environment jsdom
// standard-record-header S1-S4, S7 on an Arconte document: the standard header with its own
// actions, key fields and status path. Only fetch is faked.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import ReviewPage from '../ReviewPage';
import type { ArconteDocument } from '../../lib/contract';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, makeDoc, me, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

beforeEach(resetNav);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(over: Partial<ArconteDocument>, grants: readonly string[] = ADMIN_GRANTS) {
  const doc = makeDoc(over);
  installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents/doc-1' ? json(doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: doc.code });
}

function keys(): Array<[string, string]> {
  return Array.from(screen.getByTestId('record-keys').children).map((cell) => [
    cell.querySelector('dt')!.textContent!,
    cell.querySelector('dd')!.textContent!.replace(/\u00A0/g, ' '),
  ]);
}

const steps = () =>
  within(screen.getByRole('list', { name: 'Estado' }))
    .getAllByRole('listitem')
    .map((li) => li.textContent);

const voucher = {
  documentType: 'Factura',
  letter: 'A',
  pointOfSale: '0004',
  documentNumber: '00001288',
  supplierName: 'Distribuidora Norte S.A.',
  issueDate: '2026-12-19',
  totalAmount: '325500.00',
  currency: 'ARS',
  confidence: '94',
};

describe('the header of a document', () => {
  it('has the icon, type, code, its actions and the five key fields', async () => {
    await open(voucher);
    expect(screen.getByTestId('record-icon').getAttribute('data-icon')).toBe('document');
    expect(screen.getByText('Documento')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeTruthy();
    expect(keys()).toEqual([
      ['Proveedor', 'Distribuidora Norte S.A.'],
      ['Comprobante', 'Factura A 0004-00001288'],
      ['Total', '$ 325.500,00'],
      ['Emisión', '19/12/2026'],
      ['Confianza', '94%'],
    ]);
    // The confidence is a key field now, said once.
    expect(screen.queryByText(/Confianza promedio/)).toBeNull();
  });

  it('shows a credit note negative and «—» for what is empty', async () => {
    await open({
      ...voucher,
      documentType: 'NotaCredito',
      supplierName: undefined,
      issueDate: undefined,
      confidence: undefined,
    });
    expect(keys()).toEqual([
      ['Proveedor', '—'],
      ['Comprobante', 'Nota de crédito A 0004-00001288'],
      ['Total', '− $ 325.500,00'],
      ['Emisión', '—'],
      ['Confianza', '—'],
    ]);
  });

  it('says «Sin acceso» for what the person cannot read', async () => {
    await open(
      { ...voucher, supplierName: undefined, documentNumber: undefined, confidence: undefined },
      ['arconte_documents:read', 'arconte_documents.totalAmount:read'],
    );
    const values = Object.fromEntries(keys());
    expect(values.Proveedor).toBe('Sin acceso');
    expect(values.Comprobante).toBe('Sin acceso');
    expect(values['Emisión']).toBe('Sin acceso');
    expect(values.Confianza).toBe('Sin acceso');
    expect(values.Total).toContain('325.500,00');
  });

  it('a voided document has one segment instead of the path', async () => {
    await open({ ...voucher, status: 'voided', voidReason: 'Duplicado' });
    expect(steps()).toEqual(['Anulado — sin pasos siguientes']);
  });

  it('keeps why it cannot be approved next to the actions', async () => {
    await open({
      ...voucher,
      validation: [{ code: 'TOTALS', severity: 'ERROR', message: 'm' } as never],
    });
    expect(screen.getByText('Hay 1 error por resolver')).toBeTruthy();
  });
});
