// @vitest-environment jsdom
// S18: search, filters and sort of every Setup list live in the URL: they survive a reload and a
// shared link, typing replaces history, defaults are not written and unknown values fall back.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { UsersList } from '../users/UsersList';
import { PermissionSetList } from '../permission-sets/PermissionSetList';
import { PermissionSetGroupList } from '../permission-set-groups/PermissionSetGroupList';
import { CredentialList } from '../externalCredentials/CredentialList';
import { MailboxList } from '../emailMailboxes/MailboxList';
import { RecentMail } from '../emailMailboxes/MessagesPanel';
import { NavigationAdminPage } from '../NavigationAdminPage';

const AT = '2026-01-01T00:00:00.000Z';
const noop = () => {};
const params = () => Object.fromEntries(new URLSearchParams(window.location.search));
const visit = (query: string) => window.history.replaceState(null, '', `/lista${query}`);
const search = () => screen.getByRole('searchbox') as HTMLInputElement;
const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const change = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const show = (ui: React.ReactElement) =>
  render(
    <QueryTestWrapper>
      <ToastProvider>{ui}</ToastProvider>
    </QueryTestWrapper>,
  );

beforeEach(() => {
  visit('');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body =
        url === '/api/setup/permission-set-groups'
          ? { groups: [] }
          : {
              apps: [
                { slug: 'sellium', label: 'Sellium', licensed: true, sortOrder: 0, isActive: true, isSystem: true, tabs: [] },
                { slug: 'arconte', label: 'Arconte', licensed: false, sortOrder: 1, isActive: true, isSystem: true, tabs: [] },
              ],
            };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const USERS = [
  { id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
  { id: 'u2', email: 'beto@acme.test', displayName: 'Beto', isActive: false, createdAt: AT },
];
const ACCESS = {
  sets: [{ key: 'ventas', label: 'Ventas' }],
  groups: [],
  byUser: { u1: { sets: [{ key: 'ventas', label: 'Ventas' }], groups: [] } },
  setGrants: {},
  groupParts: {},
};
const users = () => <UsersList users={USERS} access={ACCESS} accessFailed={false} onRetryAccess={noop} onOpen={noop} />;
const names = () => screen.queryAllByRole('button', { name: /^Abrir a / }).map((b) => b.textContent);

describe('users', () => {
  it('typing replaces the URL without adding history entries, and defaults are not written', () => {
    visit('?vista=x');
    show(users());
    const entries = window.history.length;
    change(search(), 'a');
    change(search(), 'an');
    expect(search().value).toBe('an');
    expect(params()).toEqual({ vista: 'x', q: 'an' });
    change(select('Estado'), 'active');
    change(select('Conjunto'), 'set:ventas');
    expect(params()).toEqual({ vista: 'x', q: 'an', estado: 'activos', conjunto: 'set:ventas' });
    change(search(), '');
    change(select('Estado'), 'all');
    change(select('Conjunto'), 'all');
    expect(params()).toEqual({ vista: 'x' });
    expect(window.history.length).toBe(entries);
  });

  it('a shared link restores search, filters and sort; unknown values fall back', () => {
    visit('?estado=inactivos&q=be');
    show(users());
    expect(search().value).toBe('be');
    expect(select('Estado').value).toBe('inactive');
    expect(names()).toEqual(['Beto']);
    cleanup();
    visit('?estado=nada&conjunto=set:borrado&orden=x&dir=y');
    show(users());
    expect(select('Estado').value).toBe('all');
    expect(select('Conjunto').value).toBe('all');
    expect(names()).toEqual(['Ana', 'Beto']);
    cleanup();
    visit('?orden=persona&dir=desc');
    show(users());
    expect(names()).toEqual(['Beto', 'Ana']);
  });

  it('follows back and forward', () => {
    show(users());
    act(() => {
      visit('?q=beto');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(search().value).toBe('beto');
    expect(names()).toEqual(['Beto']);
  });
});

const set = (key: string, label: string, grants: string[] = []) => ({
  id: key, key, label, description: null, grants, createdAt: AT, updatedAt: AT, peopleTotal: 0,
});

describe('permission sets and groups', () => {
  const sets = () => (
    <PermissionSetList sets={[set('a', 'Administradores'), set('v', 'Ventas')]} onOpen={noop} onClone={noop} onDelete={noop} onCreate={noop} />
  );
  it('sets: q, en, personas and orden', () => {
    visit('?q=ven&personas=sin&orden=nombre-z');
    show(sets());
    expect(search().value).toBe('ven');
    expect(select('Personas').value).toBe('sin');
    expect(select('Ordenar por').value).toBe('nz');
    change(select('App'), 'Sellium');
    expect(params()).toEqual({ q: 'ven', personas: 'sin', orden: 'nombre-z', en: 'sellium' });
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    expect(params()).toEqual({ orden: 'nombre-z' });
    change(select('Ordenar por'), 'n');
    expect(params()).toEqual({});
  });

  it('groups: q, orden and dir', () => {
    visit('?q=equ');
    show(
      <PermissionSetGroupList
        groups={[{ id: 'g', key: 'g', label: 'Equipo', description: null, componentSets: [], createdAt: AT, updatedAt: AT }]}
        onOpen={noop}
        onClone={noop}
        onDelete={noop}
        onCreate={noop}
      />,
    );
    expect(search().value).toBe('equ');
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: /^Personas/ }));
    expect(params()).toEqual({ q: 'equ', orden: 'personas' });
  });
});

describe('credentials, mail and company apps', () => {
  it('credentials: q, estado and orden', () => {
    visit('?q=open&estado=sin-comprobar');
    show(
      <CredentialList
        credentials={[{ provider: 'openai', label: 'OpenAI', authType: 'bearer', configured: true }] as never}
        mailboxesOf={() => []}
        onEdit={noop}
        onRemove={noop}
      />,
    );
    expect(search().value).toBe('open');
    expect(select('Estado').value).toBe('unchecked');
    change(select('Estado'), 'all');
    expect(params()).toEqual({ q: 'open' });
  });

  const mailbox = (id: string) => ({ id, key: id, name: `Casilla ${id}`, purpose: 'arconte', aliasAddress: `${id}@x.test` });
  it('mailboxes as a table: q, estado and orden', () => {
    visit('?q=casilla%20b');
    show(
      <MailboxList
        entries={['a', 'b', 'c', 'd'].map((id) => ({ mailbox: mailbox(id) as never, messages: [] }))}
        onOpen={noop}
        onRemove={noop}
      />,
    );
    expect(search().value).toBe('casilla b');
    expect(screen.getByRole('status').textContent).toBe('1 de 4 casillas');
    change(search(), '');
    expect(params()).toEqual({});
  });

  it('last mails keep their own parameters, apart from the mailbox ones', () => {
    visit('?q=otra&correo=hola&resultado=nada&correoCasilla=borrada');
    const message = { id: 'm', from: 'a@b.test', subject: 'hola', receivedAt: AT, result: 'created', documentsCreated: 1, discarded: [] };
    show(<RecentMail rows={[{ message: message as never, mailboxId: 'a', mailboxName: 'A' }]} mailboxes={[{ id: 'a', name: 'A' }]} failed={false} onRetry={noop} />);
    expect(search().value).toBe('hola');
    expect(select('Casilla').value).toBe('');
    expect(select('Resultado').value).toBe('');
    change(select('Casilla'), 'a');
    expect(params()).toMatchObject({ q: 'otra', correo: 'hola', correoCasilla: 'a' });
  });

  it('company apps: q and estado', async () => {
    visit('?estado=no-contratadas');
    show(<NavigationAdminPage />);
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
    expect(select('Estado').value).toBe('no');
    expect(within(screen.getByRole('table')).queryByRole('link', { name: 'Sellium' })).toBeNull();
    change(select('Estado'), 'all');
    change(search(), 'sel');
    expect(params()).toEqual({ q: 'sel' });
  });
});
