// @vitest-environment jsdom
// S3c: «Para resolver» never lists, counts or points at a check about a field the person cannot read.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ToResolvePanel from '../ToResolvePanel';
import type { ArconteValidationCheck } from '../../lib/contract';
import { makeDoc } from './kit';

// Severities travel as text (`severityOf` compares strings), so the test writes them as text.
const check = (over: Partial<Omit<ArconteValidationCheck, 'severity'>> & { severity?: 'OK' | 'WARN' | 'ERROR' }) =>
  ({ code: 'X', severity: 'ERROR', message: 'm', ...over }) as unknown as ArconteValidationCheck;

function panel(checks: ArconteValidationCheck[], hidden: string[], low: string[] = []) {
  return render(
    <ToResolvePanel
      doc={makeDoc()}
      checks={checks}
      low={low}
      dirty={false}
      canSave={false}
      saving={false}
      readOnly={false}
      canReread
      canRead={(k) => !hidden.includes(k)}
      onGo={vi.fn()}
      onLines={vi.fn()}
      onSave={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('ToResolvePanel and unreadable fields', () => {
  it('does not list a check whose own field is unreadable, nor point at it', () => {
    panel([check({ code: 'CAE', field: 'cae', message: 'CAE 7412 vencido' })], ['cae']);
    expect(screen.queryByText(/7412/)).toBeNull();
    expect(screen.queryByText('Revisá el CAE')).toBeNull();
    expect(screen.queryByRole('button', { name: /Ir al campo/ })).toBeNull();
    expect(screen.queryByText('1 error')).toBeNull();
    expect(screen.queryByText('Listo para aprobar')).toBeNull();
    expect(screen.getByText('Hay controles pendientes sobre campos que no podés ver.')).toBeTruthy();
  });

  it('does not list a check tied to an unreadable field even without `field` (CUIT, renglones, totales)', () => {
    panel(
      [
        check({ code: 'SUPPLIER_TAX_ID', message: 'CUIT 30-25179338-3 inválido' }),
        check({ code: 'LINES', severity: 'WARN', message: 'Renglones 99' }),
        check({ code: 'TOTALS', severity: 'OK', message: 'Total 1210' }),
      ],
      ['supplierTaxId', 'lines', 'totalAmount'],
    );
    expect(screen.queryByText(/30-25179338-3/)).toBeNull();
    expect(screen.queryByText(/Renglones 99/)).toBeNull();
    expect(screen.queryByText(/Total 1210/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver renglones' })).toBeNull();
    expect(screen.getByText('0 controles correctos')).toBeTruthy();
  });

  it('still lists and points at checks on readable fields', () => {
    panel([check({ code: 'CAE', field: 'cae', message: 'CAE vencido' }), check({ code: 'BUYER_TAX_ID', severity: 'OK', message: 'ok' })], ['supplierTaxId']);
    expect(screen.getByText('Revisá el CAE')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ir al campo: CAE' })).toBeTruthy();
    expect(screen.getByText('1 control correcto')).toBeTruthy();
  });

  it('does not offer low-confidence chips for unreadable fields', () => {
    panel([check({ code: 'CONFIDENCE', severity: 'WARN', message: 'baja' })], ['cae'], ['cae', 'totalAmount']);
    expect(screen.queryByRole('button', { name: 'Ir al campo: CAE' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Ir al campo: Total' }).length).toBeGreaterThan(0);
  });
});
