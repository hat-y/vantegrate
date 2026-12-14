// @vitest-environment jsdom
// «¿Quién puede…?» of an «Abrir» permission and the group exceptions (T6 · S4): «Abrir» is held
// through `available` or `visible`, so an exception cuts it only when nothing else still grants it.
// Only HTTP is mocked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionCatalogPage } from '../PermissionCatalogPage';

const AT = '2026-01-01T00:00:00.000Z';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const AV = 'tab.sellium.orders:available';
const VI = 'tab.sellium.orders:visible';
const set = (key: string, label: string, grants: string[]) => ({
  id: `id-${key}`, key, label, description: null, grants, createdAt: AT, updatedAt: AT,
});
const sets = [set('solo-ver', 'Solo menú', [VI]), set('ambas', 'Ambas', [AV, VI])];
const group = (key: string, label: string, setKey: string, muteKeys: string[]) => ({
  id: `gid-${key}`, key, label, description: null,
  componentSets: [{ id: `id-${setKey}`, key: setKey, label: setKey }],
  mutingSetKey: `${key}-muting`, createdAt: AT, updatedAt: AT,
  _mutes: muteKeys,
});
const groups = [
  group('g-menu', 'G menú', 'solo-ver', [VI]),
  group('g-ambas-ver', 'G ambas sin menú', 'ambas', [VI]),
  group('g-ambas-abrir', 'G ambas sin abrir', 'ambas', [AV]),
  group('g-ambas-todo', 'G ambas sin nada', 'ambas', [AV, VI]),
];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/setup/permission-sets') return json(sets);
      if (url === '/api/setup/permission-set-groups') return json({ groups: groups.map(({ _mutes, ...g }) => g) });
      const m = /muting-permission-sets\/(.+)$/.exec(url);
      if (m) {
        const g = groups.find((x) => x.mutingSetKey === m[1])!;
        return json({ id: `m-${g.key}`, key: m[1], label: `Excepción ${g.label}`, permissionSetGroupId: g.id, permissionSetGroupKey: g.key, mutes: g._mutes, createdAt: AT, updatedAt: AT });
      }
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog')
        return json({ tabs: [{ appName: 'sellium', appLabel: 'Sellium', tabSlug: 'orders', tabLabel: 'Pedidos', tabId: 't1', permApp: 'sellium', permTab: 'orders' }] });
      if (url === '/api/setup/vantios/actions') return json({ message: 'no' }, 403);
      if (/\/assignments$/.test(url)) return json({ assignments: [] });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const who = () => screen.getByRole('complementary', { name: 'Quién puede' });
const names = (list: string) => within(within(who()).getByRole('list', { name: list })).getAllByRole('listitem').map((li) => li.textContent ?? '');

async function open(phrase: string) {
  render(<QueryTestWrapper><PermissionCatalogPage /></QueryTestWrapper>);
  fireEvent.click(await screen.findByRole('button', { name: phrase }));
  await screen.findByRole('heading', { name: new RegExp(`¿Quién puede`) });
  await vi.waitFor(() => expect(within(who()).queryByText('Calculando los grupos…')).toBeNull());
}

describe('«Abrir» satisfied by «Ver en el menú» and the exceptions', () => {
  it('«Abrir»: a group is cut only when no key that still grants it remains', async () => {
    await open('Abrir Pedidos (Sellium)');
    // Exception on `visible` removes the only key of «Solo menú»; on `available` or `visible` alone
    // «Ambas» still grants it through the other key.
    expect(names('Grupos que lo dan').sort()).toEqual(['G ambas sin abrir', 'G ambas sin menú']);
    const cut = names('Grupos que lo quitan');
    expect(cut).toHaveLength(2);
    expect(cut.join('|')).toContain('G menú');
    expect(cut.join('|')).toContain('G ambas sin nada');
  });

  it('«Ver en el menú»: an exception on `available` does not cut it', async () => {
    await open('Ver Pedidos (Sellium) en el menú');
    expect(names('Grupos que lo dan')).toEqual(['G ambas sin abrir']);
    const cut = names('Grupos que lo quitan').join('|');
    expect(cut).toContain('G menú');
    expect(cut).toContain('G ambas sin menú');
    expect(cut).toContain('G ambas sin nada');
    expect(cut).not.toContain('G ambas sin abrir');
  });
});
