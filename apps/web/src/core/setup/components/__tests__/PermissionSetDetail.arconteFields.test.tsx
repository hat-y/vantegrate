// @vitest-environment jsdom
// S1: the Arconte document fields (the 20 of the review screen plus «Renglones») are in the field
// grid of «Datos» with Ver / Editar and are saved as exactly `arconte_documents.<apiName>:read|edit`.
// The live catalog knows nothing of Arconte; only the HTTP boundary is mocked.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import type { PermissionSetDto } from '../../permissions/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetDetail } from '../PermissionSetDetail';

const AT = '2026-01-01T00:00:00.000Z';
const OBJECT = 'Documentos de Arconte';
const KEYS = [
  'documentType', 'letter', 'supplierName', 'supplierForeign', 'supplierTaxId', 'buyerName', 'buyerTaxId',
  'pointOfSale', 'documentNumber', 'issueDate', 'dueDate', 'paymentTerms', 'currency', 'netAmount',
  'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount', 'cae', 'caeDueDate', 'lines',
];

const base: PermissionSetDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  description: null,
  grants: ['arconte_documents:read', 'arconte_documents:edit'],
  createdAt: AT,
  updatedAt: AT,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let puts: Array<{ grants?: string[] }>;

beforeEach(() => {
  puts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      if (url === '/api/setup/vantios/actions') return json([]);
      if (url === '/api/setup/permission-sets/ventas' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { grants?: string[] };
        puts.push(body);
        return json({ ...base, ...body, updatedAt: '2026-02-02T00:00:00.000Z' });
      }
      if (url === '/api/setup/permission-sets/ventas/assignments') return json({ assignments: [] });
      if (url === '/api/setup/users') return json({ users: [] });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ initial }: { initial: PermissionSetDto }) {
  const [set, setSet] = useState(initial);
  return <PermissionSetDetail set={set} onSetUpdated={setSet} onClone={() => {}} onDelete={() => {}} />;
}

async function openArconteFields(grants: string[]) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host initial={{ ...base, grants }} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('tab', { name: 'Datos' });
  fireEvent.click(screen.getByRole('tab', { name: /^Datos/ }));
  const list = await screen.findByRole('list', { name: 'Objetos' });
  fireEvent.click(within(list).getByRole('button', { name: new RegExp(`^${OBJECT}`) }));
}
const radio = (label: string, level: 'ver' | 'editar' | 'oculto') =>
  screen.getByRole('radio', { name: `${OBJECT} · ${label}: ${level}` }) as HTMLInputElement;

async function save(): Promise<string[]> {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  return puts[0].grants ?? [];
}

describe('Arconte document fields in «Datos»', () => {
  it('lists the 20 fields of the review screen plus Renglones with their Spanish labels', async () => {
    await openArconteFields(['arconte_documents:read']);
    for (const label of [
      'Tipo de documento', 'Letra', 'Proveedor', 'Proveedor del exterior', 'CUIT del proveedor', 'Cliente',
      'CUIT del cliente', 'Punto de venta', 'Número', 'Fecha de emisión', 'Vencimiento', 'Condición de pago',
      'Moneda', 'Neto gravado', 'No gravado / exento', 'IVA', 'Otros impuestos y percepciones', 'Total leído',
      'CAE', 'Vencimiento del CAE', 'Renglones',
    ]) {
      expect(radio(label, 'ver')).toBeTruthy();
    }
    expect(screen.getAllByRole('radio', { name: new RegExp(`^${OBJECT} · .*: editar$`) })).toHaveLength(21);
  });

  it('saves exactly arconte_documents.<apiName>:read|edit for what the admin picked', async () => {
    await openArconteFields(['arconte_documents:read', 'arconte_documents:edit']);
    fireEvent.click(radio('Total leído', 'editar'));
    fireEvent.click(radio('Renglones', 'ver'));
    fireEvent.click(radio('CAE', 'oculto'));
    const grants = (await save()).filter((g) => g.startsWith('arconte_documents.'));
    expect(grants).toContain('arconte_documents.totalAmount:edit');
    expect(grants).toContain('arconte_documents.lines:read');
    expect(grants).not.toContain('arconte_documents.lines:edit');
    expect(grants.filter((g) => g.startsWith('arconte_documents.cae:'))).toEqual([]);
    for (const g of grants) {
      expect(g).toMatch(/^arconte_documents\.[A-Za-z]+:(read|edit)$/);
      expect(KEYS).toContain(g.slice('arconte_documents.'.length).split(':')[0]);
    }
  });

  it('keeps the object grants and shows the saved field grants as picked', async () => {
    await openArconteFields([
      'arconte_documents:read',
      'arconte_documents:edit',
      'arconte_documents.supplierName:read',
      'arconte_documents.supplierName:edit',
      'arconte_documents.totalAmount:read',
    ]);
    expect(radio('Proveedor', 'editar').checked).toBe(true);
    expect(radio('Total leído', 'ver').checked).toBe(true);
    expect(radio('CAE', 'oculto').checked).toBe(true);
  });
});
