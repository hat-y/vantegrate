// @vitest-environment jsdom
// sellium-records S21: the lines of a document look like every table inside a record.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import LinesTab from '../LinesTab';
import type { LineDraft } from '../../lib/review';

const line = (uid: number): LineDraft => ({
  uid,
  code: `C${uid}`,
  description: `Producto ${uid}`,
  quantity: '1,00',
  unit: 'unidad',
  unitPrice: '10,00',
  vatRate: '21,00',
  amount: '10,00',
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('«Renglones»', () => {
  it('is a card with title, count, its action in the header and the table of the platform', () => {
    const onChange = vi.fn();
    render(<LinesTab lines={[line(1), line(2)]} currency="ARS" locked={false} onChange={onChange} />);
    const section = screen.getByRole('region', { name: 'Renglones' });
    expect(section.hasAttribute('data-record-section')).toBe(true);
    expect(section.textContent).toContain('(2)');
    const table = within(section).getByRole('table', { name: 'Renglones del documento' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Renglón', 'Código', 'Descripción', 'Cantidad', 'Unidad', 'Precio unit.', 'IVA %', 'Importe', 'Quitar',
    ]);
    expect(within(table).getAllByTestId('arconte-line')).toHaveLength(2);
    const add = screen.getByRole('button', { name: 'Agregar renglón' });
    expect(add.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(add);
    expect(onChange.mock.lastCall?.[0]).toHaveLength(3);
  });

  it('on a phone is one card per line, each field with its name', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    render(<LinesTab lines={[line(1)]} currency="ARS" locked={false} onChange={() => {}} />);
    const [card] = screen.getAllByTestId('arconte-line');
    expect(card.getAttribute('role')).toBe('listitem');
    expect(within(card).getByLabelText('Descripción, renglón 1')).toBeTruthy();
    expect(card.textContent).toContain('Precio unitario');
    expect(within(card).getByRole('button', { name: 'Quitar renglón 1' })).toBeTruthy();
  });

  it('says it read no lines', () => {
    render(<LinesTab lines={[]} currency="ARS" locked={false} onChange={() => {}} />);
    expect(screen.getByText('Arconte no leyó renglones en este documento.')).toBeTruthy();
  });
});
