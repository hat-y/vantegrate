// @vitest-environment jsdom
// sellium-records S15: «Posible documento duplicado» says which document it looks like.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ToResolvePanel from '../ToResolvePanel';
import type { ArconteDocument, ArconteValidationCheck } from '../../lib/contract';
import { makeDoc } from './kit';

const TEXT = 'ARC-000007 ya existe con el mismo CUIT, tipo, punto de venta y número.';
const check = { code: 'DUPLICATE', severity: 'ERROR', message: TEXT, field: 'documentNumber' } as unknown as ArconteValidationCheck;
const OTHER = {
  id: 'doc-7',
  code: 'ARC-000007',
  status: 'approved',
  supplierName: 'Pampa Norte S.R.L.',
  documentType: 'Factura',
  letter: 'A',
  pointOfSale: '0004',
  documentNumber: '00012345',
  totalAmount: '1210.00',
  currency: 'ARS',
};

function panel(duplicateOf?: ArconteDocument['duplicateOf']) {
  render(
    <ToResolvePanel
      doc={makeDoc({ duplicateOf })}
      checks={[check]}
      low={[]}
      dirty={false}
      canSave={false}
      saving={false}
      readOnly={false}
      canReread
      canRead={() => true}
      onGo={vi.fn()}
      onLines={vi.fn()}
      onSave={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('a possible duplicate document', () => {
  it('names the other one with its supplier, voucher, total and status, and links to it', () => {
    panel(OTHER);
    expect(screen.getByTestId('to-resolve').textContent).toContain(
      'Se parece a ARC-000007: Pampa Norte S.R.L. · Factura A 0004-00012345 · $ 1.210,00 · Aprobado',
    );
    const link = screen.getByRole('link', { name: 'Abrir ARC-000007' });
    expect(link.getAttribute('href')).toBe('/arconte/mesa-de-entrada/doc-7');
    expect(link.className.split(' ')).toContain('underline');
  });

  it('does not say what the person may not read', () => {
    panel({ id: 'doc-7', code: 'ARC-000007', status: 'review', documentNumber: '00012345' });
    const text = screen.getByTestId('to-resolve').textContent;
    expect(text).toContain('Se parece a ARC-000007: N.º 00012345 · Revisión');
    expect(text).not.toContain('Pampa');
    expect(text).not.toContain('$');
  });

  it('keeps the stored text when the answer names no document', () => {
    panel(undefined);
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
