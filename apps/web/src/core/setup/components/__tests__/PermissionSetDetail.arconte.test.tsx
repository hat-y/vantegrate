// @vitest-environment jsdom
// T10 / S14, S13: Arconte's app-level actions («Ver documentos», «Editar documentos», …) live in
// «Apps y acciones» under the Arconte block, once, and write exactly the grants the backend checks.
// Only the HTTP boundary is mocked.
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
const READ = 'arconte_documents:read';
const EDIT = 'arconte_documents:edit';
const DELETE = 'arconte_documents:delete';
const APPROVE = 'tool.arconte_approve:execute';
const EXPORT = 'tool.arconte_export:execute';
const VOID = 'tool.arconte_void:execute';
const REPROCESS = 'tool.arconte_reprocess:execute';
const SETTINGS = 'tool.arconte-settings:execute';
const VANTIOS_APPROVE = 'tool.vantios-arconte-approve:execute';
const BASE_GRANTS = ['customers:read', 'tool.chat-console-read:execute', 'tab.sellium.chat-console:available', VANTIOS_APPROVE];

const base: PermissionSetDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  description: null,
  grants: BASE_GRANTS,
  createdAt: AT,
  updatedAt: AT,
};

const entry = (appName: string, appLabel: string, tabSlug: string, tabLabel: string) => ({
  appName,
  appLabel,
  tabSlug,
  tabLabel,
  tabId: `tab-${appName}-${tabSlug}`,
  permApp: appName,
  permTab: tabSlug,
});
const SELLIUM = entry('sellium', 'Sellium', 'chat-console', 'Consola de chat');
const THREE = [
  entry('arconte', 'Arconte', 'inbox', 'Mesa de entrada'),
  entry('arconte', 'Arconte', 'stats', 'Estadísticas'),
  entry('arconte', 'Arconte', 'documents', 'Documentos'),
  SELLIUM,
];
const ONE = [entry('arconte', 'Arconte', 'stats', 'Estadísticas'), SELLIUM];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let tabs: unknown[];
let puts: Array<{ grants?: string[] }>;

beforeEach(() => {
  tabs = THREE;
  puts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs });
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
async function openApps(grants: string[] = BASE_GRANTS) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host initial={{ ...base, grants }} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('tab', { name: 'Datos' });
  fireEvent.click(screen.getByRole('tab', { name: /^Apps y acciones/ }));
  await screen.findByRole('region', { name: 'Arconte' }).catch(() => undefined);
}
const arconte = () => within(screen.getByRole('region', { name: 'Arconte' }));
const sw = (name: string) => arconte().getByRole('switch', { name }) as HTMLButtonElement;
const on = (name: string) => sw(name).getAttribute('aria-checked') === 'true';
async function save(): Promise<string[]> {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  return puts[0].grants ?? [];
}

const CONTROLS: Array<[string, string]> = [
  ['Ver documentos', READ],
  ['Editar documentos', EDIT],
  ['Eliminar documentos', DELETE],
  ['Releer documentos', REPROCESS],
  ['Aprobar facturas', APPROVE],
  ['Exportar facturas aprobadas', EXPORT],
  ['Anular documentos', VOID],
  ['Configurar Arconte', SETTINGS],
];
const ALL_KEYS = CONTROLS.map(([, key]) => key);

describe('Arconte app-level actions in «Apps y acciones»', () => {
  it.each([
    ['three Arconte tabs', THREE],
    ['one Arconte tab', ONE],
  ])('renders the eight controls once, whatever the tabs (%s)', async (_n, list) => {
    tabs = list;
    await openApps();
    for (const [label] of CONTROLS) {
      expect(screen.getAllByRole('switch', { name: label })).toHaveLength(1);
      expect(within(screen.getByRole('region', { name: 'Arconte' })).getAllByRole('switch', { name: label })).toHaveLength(1);
    }
    expect(screen.queryByRole('switch', { name: 'Ver documentos' })).toBeTruthy();
    // each has a one-line description
    expect(arconte().getByText('Ver facturas, estadísticas y precios de compra.')).toBeTruthy();
    expect(arconte().getByText('Corregir datos y subir documentos.')).toBeTruthy();
  });

  it('does not show them where the organization has no Arconte tabs', async () => {
    tabs = [SELLIUM];
    await openApps();
    await screen.findByRole('region', { name: 'Sellium' });
    expect(screen.queryByRole('switch', { name: 'Ver documentos' })).toBeNull();
  });

  it.each(CONTROLS)('«%s» writes exactly its own key (and the one it needs) and nothing else', async (label, key) => {
    await openApps();
    if (key !== READ) fireEvent.click(sw('Ver documentos'));
    if (key === REPROCESS) fireEvent.click(sw('Editar documentos'));
    fireEvent.click(sw(label));
    expect(on(label)).toBe(true);
    const grants = await save();
    const added = grants.filter((g) => !BASE_GRANTS.includes(g)).sort();
    const needed = key === READ ? [READ] : key === REPROCESS ? [READ, EDIT, key] : [READ, key];
    expect(added).toEqual(needed.sort());
    expect(BASE_GRANTS.every((g) => grants.includes(g))).toBe(true);
    expect(grants.filter((g) => g.startsWith('tool.vantios-'))).toEqual([VANTIOS_APPROVE]);
  });

  it('blocks the seven that need «Ver documentos» until it is on, and says why', async () => {
    await openApps();
    for (const [label, key] of CONTROLS.filter(([, k]) => k !== READ)) {
      expect(sw(label).disabled).toBe(true);
      void key;
    }
    expect(arconte().getAllByText('Necesita «Ver documentos».').length).toBeGreaterThan(0);
    fireEvent.click(sw('Ver documentos'));
    for (const [label] of CONTROLS.filter(([, k]) => k !== REPROCESS)) expect(sw(label).disabled).toBe(false);
    expect(sw('Releer documentos').disabled).toBe(true);
    expect(arconte().getByText('Necesita «Editar documentos».')).toBeTruthy();
    fireEvent.click(sw('Editar documentos'));
    expect(sw('Releer documentos').disabled).toBe(false);
  });

  it('turning «Ver documentos» off clears what needed it, says so, and leaves VantiOS grants alone', async () => {
    await openApps([...BASE_GRANTS, READ, EDIT, REPROCESS, APPROVE, EXPORT, VOID, SETTINGS]);
    fireEvent.click(sw('Ver documentos'));
    for (const [label] of CONTROLS) expect(on(label)).toBe(false);
    const note = arconte().getByRole('status');
    expect(note.textContent).toBe(
      'Al quitar «Ver documentos» también se quitó: Editar documentos, Releer documentos, Aprobar facturas, Exportar facturas aprobadas, Anular documentos, Configurar Arconte.',
    );
    const grants = await save();
    expect(grants).toEqual([...BASE_GRANTS].sort());
  });

  it('«Permitir todo» turns on all eight Arconte actions, including the sensitive ones, without touching VantiOS', async () => {
    await openApps();
    fireEvent.click(arconte().getByRole('button', { name: 'Permitir todo' }));
    for (const [label] of CONTROLS) expect(on(label)).toBe(true);
    const all = await save();
    for (const key of ALL_KEYS) expect(all).toContain(key);
    expect(all).toContain(VANTIOS_APPROVE);
  });

  it('«Quitar todo» removes all eight Arconte actions without touching VantiOS', async () => {
    await openApps([...BASE_GRANTS, ...ALL_KEYS]);
    fireEvent.click(arconte().getByRole('button', { name: 'Quitar todo' }));
    for (const [label] of CONTROLS) expect(on(label)).toBe(false);
    const none = await save();
    for (const key of ALL_KEYS) expect(none).not.toContain(key);
    expect(none).toContain(VANTIOS_APPROVE);
  });

  it('shows no grant keys in text or tooltips (S13)', async () => {
    await openApps([...BASE_GRANTS, READ, APPROVE]);
    const text = document.body.textContent ?? '';
    for (const [, key] of CONTROLS) expect(text).not.toContain(key.split(':')[0]);
    expect(text).not.toMatch(/arconte_documents|tool\.arconte/);
    const titles = [...document.querySelectorAll('[title]')].map((n) => n.getAttribute('title') ?? '');
    expect(titles.filter((t) => /arconte_|tool\.|:read|:edit|:delete|:execute/.test(t))).toEqual([]);
  });

  it('Resumen lists them and adds no sensitive sentence', async () => {
    await openApps([...BASE_GRANTS, READ, DELETE, APPROVE, EXPORT]);
    fireEvent.click(screen.getByRole('tab', { name: /^Resumen/ }));
    const row = within(screen.getByRole('table', { name: 'Apps y acciones' })).getByRole('row', { name: /^Toda la app/ });
    expect(row.textContent).toContain('Arconte');
    expect(row.textContent).toContain('Ver documentos · Eliminar documentos · Aprobar facturas · Exportar facturas aprobadas');
    expect(screen.queryByRole('note')).toBeNull();
    expect(document.body.textContent).not.toContain('En Arconte puede eliminar documentos');
  });
});
