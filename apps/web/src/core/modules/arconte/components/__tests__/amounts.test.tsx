// @vitest-environment jsdom
// Amounts that add up, seen from the outside: a credit note is shown negative, a missing currency
// is never pesos, and a VAT that does not match the lines is explained once.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import ConversationDocumentCard from '../ConversationDocumentCard';
import InboxPage from '../InboxPage';
import InsightsPage from '../InsightsPage';
import ReviewPage from '../ReviewPage';
import type { ArconteDocument, ArconteInsights } from '../../lib/contract';
import { SETTINGS, installFetch, json, listOf, makeDoc, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

beforeEach(() => {
  resetNav();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOCS = [
  makeDoc({ id: 'a', code: 'ARC-000004', documentType: 'NotaCredito', totalAmount: '50000.00' }),
  makeDoc({ id: 'b', code: 'ARC-000003', documentType: 'NotaCredito', totalAmount: '-30.00', currency: 'USD' }),
  makeDoc({ id: 'c', code: 'ARC-000002', totalAmount: '7000.00', currency: undefined }),
  makeDoc({ id: 'd', code: 'ARC-000001', totalAmount: '1210.00' }),
];

function inbox() {
  installFetch(
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents' ? json(listOf(DOCS)) : undefined),
  );
  return renderWithProviders(<InboxPage />);
}

const rowText = (code: string) => screen.getByTestId(`arconte-row-${code}`).textContent ?? '';

function expectTotals(text: (code: string) => string) {
  expect(text('ARC-000004')).toContain('− $ 50.000,00');
  expect(text('ARC-000003')).toContain('− US$ 30,00');
  expect(text('ARC-000002')).toContain('7.000,00 · Sin moneda');
  expect(text('ARC-000002')).not.toContain('$');
  expect(text('ARC-000001')).toContain('$ 1.210,00');
  expect(text('ARC-000001')).not.toContain('−');
}

describe('totals in the inbox', () => {
  it('shows credit notes negative and no pesos without a currency, in the table', async () => {
    inbox();
    await screen.findByTestId('arconte-row-ARC-000004');
    expectTotals(rowText);
  });

  it('does the same in the phone cards', async () => {
    const measure: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          measure.push(fn);
        }
        observe() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    inbox();
    await screen.findByTestId('arconte-row-ARC-000004');
    act(() => measure.forEach((fn) => fn()));
    expect(screen.getByTestId('data-table-cards')).toBeTruthy();
    expectTotals(rowText);
    width.mockRestore();
  });
});

const line = (n: number, vatRate: string, amount: string) => ({
  lineNumber: n,
  description: `Renglón ${n}`,
  quantity: '1.0000',
  unitPrice: amount,
  vatRate,
  amount,
});

const vatError = (message: string) =>
  ({ code: 'VAT', severity: 'ERROR', field: 'vatAmount', message }) as never;

const ONE_RATE = 'El 21 % de $ 262.500,00 es $ 55.125,00 y se leyó $ 51.125,00.';

function wrongVat(over: Partial<ArconteDocument> = {}): ArconteDocument {
  return makeDoc({
    netAmount: '262500.00',
    vatAmount: '51125.00',
    perceptionsAmount: '11875.00',
    totalAmount: '325500.00',
    validation: [vatError(ONE_RATE)],
    lines: [line(1, '21.00', '178500.00'), line(2, '21.00', '84000.00')],
    ...over,
  });
}

async function review(doc: ArconteDocument) {
  installFetch(
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents/doc-1' ? json(doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: doc.code });
  return screen.getByTestId('to-resolve');
}

const input = (key: string) => document.getElementById(`f-${key}`) as HTMLInputElement;
const vatHint = () => screen.queryByText(/de IVA y no coinciden con el IVA leído/);

describe('the card of a document in the chat', () => {
  it('shows a credit note negative and a missing currency apart', async () => {
    installFetch();
    renderWithProviders(
      <>
        <ConversationDocumentCard doc={DOCS[0]} />
        <ConversationDocumentCard doc={DOCS[2]} />
        <ConversationDocumentCard doc={DOCS[3]} />
      </>,
    );
    await screen.findByText('− $ 50.000,00');
    expect(screen.getByText('7.000,00 · Sin moneda')).toBeTruthy();
    expect(screen.getByText('$ 1.210,00')).toBeTruthy();
  });
});

describe('the VAT check in the review', () => {
  it('names the rate, goes to the field and does not repeat the hint under it', async () => {
    const panel = await review(wrongVat());
    expect(within(panel).getByText('El IVA no coincide con el 21 %')).toBeTruthy();
    expect(within(panel).getByText(ONE_RATE)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Ir al campo: IVA' }));
    expect(document.activeElement).toBe(input('vatAmount'));
    expect(document.getElementById('m-vatAmount')?.textContent).toContain(ONE_RATE);
    expect(vatHint()).toBeNull();

    // Once the VAT is edited the saved check is stale: the live hint is back.
    fireEvent.change(input('vatAmount'), { target: { value: '50.000,00' } });
    expect(vatHint()).toBeTruthy();
  });

  it('speaks of the lines when there are several rates', async () => {
    const message = 'Según los renglones el IVA es $ 315,00 y se leyó $ 420,00.';
    const panel = await review(wrongVat({ validation: [vatError(message)] }));
    expect(within(panel).getByText('El IVA no coincide con los renglones')).toBeTruthy();
    expect(within(panel).getByText(message)).toBeTruthy();
  });

  it('lists the passed check as «IVA por alícuota» and keeps the hint without the check', async () => {
    const passed = { code: 'VAT', severity: 'OK', field: 'vatAmount', message: 'ok' } as never;
    const panel = await review(wrongVat({ validation: [passed] }));
    expect(within(panel).getAllByText('IVA por alícuota').length).toBeGreaterThan(0);
    expect(vatHint()).toBeTruthy();
  });
});

describe('a document without currency in the review', () => {
  const missing = {
    code: 'REQUIRED',
    severity: 'ERROR',
    message: 'No se pudo leer: Moneda.',
  } as never;

  it('shows the currency empty and marked, without pesos, and goes to it', async () => {
    const panel = await review(makeDoc({ currency: undefined, validation: [missing] }));
    const field = input('currency');
    expect(field.value).toBe('');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('m-currency')?.textContent).toContain('Dato obligatorio sin completar.');
    expect(screen.getByTestId('reconciliation').textContent).not.toContain('$');
    fireEvent.click(within(panel).getByRole('button', { name: 'Ir al campo: Moneda' }));
    expect(document.activeElement).toBe(field);

    fireEvent.change(field, { target: { value: 'ars' } });
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByTestId('calculated').textContent).toBe('$ 1.210,00');
  });

  it('does not mark a filled currency', async () => {
    await review(makeDoc());
    expect(input('currency').getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByTestId('calculated').textContent).toBe('$ 1.210,00');
  });
});

const slice = (key: string, total: number, amount?: string) => ({ key, total, amount, currency: undefined });

function insights(over: Partial<ArconteInsights>): ArconteInsights {
  return {
    days: 30,
    granularity: 'day',
    received: 3,
    read: 3,
    untouched: 0,
    waiting: 0,
    failed: 0,
    withAlerts: 0,
    averageSeconds: undefined,
    manualMinutes: 5,
    hoursSaved: '0.0',
    amountProcessed: '1000.00',
    amountCurrency: 'ARS',
    totals: [slice('ARS', 2, '1000.00')],
    series: [slice('2026-06-01', 3)],
    topSuppliers: [],
    byStatus: [],
    bySource: [],
    ...over,
  };
}

async function statistics(data: ArconteInsights) {
  installFetch((c) => (c.url.pathname === '/api/arconte/insights' ? json(data) : undefined));
  renderWithProviders(<InsightsPage />);
  return (await screen.findByTestId('kpi-amount')).closest('article')?.textContent ?? '';
}

describe('amounts without currency in the statistics', () => {
  it('says them apart from the pesos', async () => {
    const text = await statistics(
      insights({ totals: [slice('ARS', 2, '1000.00'), slice('Sin moneda', 1, '7000.00')] }),
    );
    expect(text).toContain('$ 1.000');
    expect(text).toContain('Sin moneda: 7.000,00 en 1 documento');
    expect(text).not.toContain('más otras monedas');
  });

  it('is never pesos when there is nothing else', async () => {
    const text = await statistics(
      insights({
        amountCurrency: 'Sin moneda',
        amountProcessed: '7000.00',
        totals: [slice('Sin moneda', 1, '7000.00')],
      }),
    );
    expect(text).toContain('7.000 · Sin moneda');
    expect(text).not.toContain('$');
  });

  it('keeps the hint of other currencies', async () => {
    const text = await statistics(
      insights({ totals: [slice('ARS', 2, '1000.00'), slice('USD', 1, '9.00')] }),
    );
    expect(text).toContain('(más otras monedas)');
    expect(text).not.toContain('Sin moneda');
  });
});
