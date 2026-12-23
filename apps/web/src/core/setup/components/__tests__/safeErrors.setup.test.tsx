// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ChatFoldersPage } from '../ChatFoldersPage';
import { CompanySettingsPage } from '../CompanySettingsPage';
import { DefaultAppSelect } from '../DefaultAppSelect';
import { NavigationAdminPage } from '../NavigationAdminPage';
import { PermissionSetGroupsPage } from '../PermissionSetGroupsPage';
import { PermissionSetsPage } from '../PermissionSetsPage';
import { MessagesPanel } from '../emailMailboxes/MessagesPanel';

const permissions = vi.fn();
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => permissions(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/setup',
}));

const offline = () => vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const show = (ui: React.ReactElement) =>
  render(
    <QueryTestWrapper>
      <ToastProvider>{ui}</ToastProvider>
    </QueryTestWrapper>,
  );
const holds = (error: string | null = null) =>
  permissions.mockReturnValue({
    permissions: new Set(error ? [] : ['tool.chat-folders:execute']),
    loading: false,
    error,
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Setup failures', () => {
  it('says in Spanish that the currency could not be loaded when the network fails', async () => {
    offline();
    show(<CompanySettingsPage />);
    expect(await screen.findByText('No se pudo cargar la moneda.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Reintentar' }).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('Failed to fetch');
  });

  it('never shows the raw detail of a failed currency load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ message: 'connection refused 10.0.0.1:5432' }, 500)));
    show(<CompanySettingsPage />);
    await screen.findAllByRole('button', { name: 'Reintentar' });
    expect(document.body.textContent).not.toContain('10.0.0.1');
  });

  it('shows no HTTP number when the navigation cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 500)));
    show(<NavigationAdminPage />);
    await screen.findByRole('button', { name: 'Reintentar' });
    expect(document.body.textContent).not.toContain('500');
  });

  it('keeps what was typed and says why a folder was not created when the network fails', async () => {
    holds();
    offline();
    show(<ChatFoldersPage initialFolders={[]} initialRules={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar carpeta' }));
    fireEvent.change(screen.getByPlaceholderText('Ventas'), { target: { value: 'Soporte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear carpeta' }));
    expect(await screen.findByText('No se pudo crear la carpeta. Intentá de nuevo.')).toBeTruthy();
    expect((screen.getByPlaceholderText('Ventas') as HTMLInputElement).value).toBe('Soporte');
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Crear carpeta' }) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it('does not call a failed permissions lookup read-only', () => {
    holds('No se pudieron cargar tus permisos.');
    show(<ChatFoldersPage initialFolders={[]} initialRules={[]} />);
    expect(screen.queryByText(/quien administra/)).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('no pudimos comprobar');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('shows a failed load of folders with a retry, not as an empty list', () => {
    holds();
    show(<ChatFoldersPage initialFolders={[]} initialRules={[]} initialError="fetch failed" />);
    expect(screen.getByText('No se pudieron cargar las carpetas y reglas.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.queryByText(/Todavía no hay/)).toBeNull();
  });

  it('retries a failed load of permission sets instead of offering the first one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply([])));
    show(<PermissionSetsPage initialSets={[]} initialError={{ message: 'fetch failed' }} />);
    expect(screen.getByRole('alert').textContent).not.toContain('fetch failed');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull());
  });

  it('retries a failed load of groups instead of offering the first one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ groups: [] })));
    show(<PermissionSetGroupsPage initialGroups={[]} initialError={{ message: 'fetch failed' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull());
  });

  it('offers to retry the apps of the starting-app picker', async () => {
    offline();
    show(<DefaultAppSelect id="app" value={null} onChange={() => {}} />);
    expect(await screen.findByText('No se pudieron cargar las aplicaciones.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('offers to retry the received mails', () => {
    const retry = vi.fn();
    render(<MessagesPanel messages={undefined} loading={false} failed onRetry={retry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(retry).toHaveBeenCalled();
  });
});
