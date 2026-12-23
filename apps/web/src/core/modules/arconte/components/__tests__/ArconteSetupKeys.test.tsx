// @vitest-environment jsdom
// Which settings Setup → Arconte can edit, and what each page sends: every control of a page is
// changed and the saved body is read. Independent of labels.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import ArconteSetupPage, { ARCONTE_SETUP_VIEWS, type ArconteSetupView } from '../ArconteSetupPage';
import { ARCONTE_SETUP_SECTION } from '@/core/setup/arconteSection';
import { SETTINGS, installFetch, json, renderWithProviders } from './kit';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

/** What the five pages before the merge (canales, fiscal, lectura, alertas, pantallas) could edit. */
const BEFORE = [
  'features.WhatsAppIntake',
  'features.WhatsAppReply',
  'features.EmailIntake',
  'features.FiscalCode',
  'fiscalFormats',
  'confidenceThreshold',
  'timeoutSec',
  'features.AutoApprove',
  'features.Reread',
  'features.Agreement',
  'features.ConfirmReading',
  'features.Duplicates',
  'features.Alerts',
  'amountPercent',
  'pricePercent',
  'oldDays',
  'dueSoonDays',
  'defaultDays',
  'defaultExportFormat',
  'manualMinutes',
];

const EDITABLE: Record<ArconteSetupView, string[]> = {
  canales: [
    'features.WhatsAppIntake',
    'features.WhatsAppReply',
    'features.EmailIntake',
    'defaultDays',
    'defaultExportFormat',
    'manualMinutes',
  ],
  lectura: [
    'confidenceThreshold',
    'timeoutSec',
    'features.AutoApprove',
    'features.Reread',
    'features.Agreement',
    'features.ConfirmReading',
    'features.Duplicates',
    'features.FiscalCode',
    'fiscalFormats',
  ],
  alertas: ['features.Alerts', 'amountPercent', 'pricePercent', 'oldDays', 'dueSoonDays'],
};

async function savedKeys(view: ArconteSetupView): Promise<string[]> {
  const item = { ...ARCONTE_SETUP_SECTION.items![0], ID: view };
  const fetch = installFetch(
    (c) => (c.url.pathname === '/api/arconte/settings' && c.method === 'GET' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/settings' && c.method === 'PUT' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname.startsWith('/api/arconte/') ? json({ message: 'sin datos' }, 403) : undefined),
  );
  renderWithProviders(
    <ArconteSetupPage view={view} section={ARCONTE_SETUP_SECTION} item={item} canManage />,
  );
  await waitFor(() => expect(screen.queryByText('Cargando configuración…')).toBeNull());
  await waitFor(() => {
    const controls = [...screen.queryAllByRole('switch'), ...screen.queryAllByRole('spinbutton'), ...screen.queryAllByRole('combobox')];
    expect(controls.length).toBeGreaterThan(0);
    expect((controls[0] as HTMLInputElement).disabled).toBe(false);
  });
  for (const toggle of screen.queryAllByRole('switch')) fireEvent.click(toggle);
  for (const box of screen.queryAllByRole('checkbox')) fireEvent.click(box);
  for (const input of screen.queryAllByRole('spinbutton') as HTMLInputElement[]) {
    fireEvent.change(input, { target: { value: String(Number(input.value) + 1) } });
  }
  for (const select of screen.queryAllByRole('combobox') as HTMLSelectElement[]) {
    const other = [...select.options].find((o) => o.value !== select.value)!;
    fireEvent.change(select, { target: { value: other.value } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(fetch.count('PUT', '/api/arconte/settings')).toBe(1));
  const body = fetch.last('PUT', '/api/arconte/settings')!.body as Record<string, unknown>;
  return Object.entries(body).flatMap(([key, value]) =>
    key === 'features' ? Object.keys(value as object).map((name) => `features.${name}`) : [key],
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Setup de Arconte: editable settings', () => {
  it('keeps every setting of the five former pages, each on one page', () => {
    expect(Object.values(EDITABLE).flat().sort()).toEqual([...BEFORE].sort());
  });

  it.each(ARCONTE_SETUP_VIEWS)('%s sends exactly the settings it shows', async (view) => {
    expect((await savedKeys(view)).sort()).toEqual([...EDITABLE[view]].sort());
  });
});
