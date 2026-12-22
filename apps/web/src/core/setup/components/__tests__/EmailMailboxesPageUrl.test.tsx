// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

/** The URL is the state of the page (`?casilla=<key>`): a tiny store the router mock writes and the hook reads. */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let params = new URLSearchParams();
  return {
    set(next: string) {
      params = new URLSearchParams(next);
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => params,
    pushes: [] as string[],
  };
});
vi.mock('next/navigation', async () => {
  const React = await import('react');
  return {
    usePathname: () => '/setup',
    useRouter: () => ({
      push: (href: string) => {
        nav.pushes.push(href);
        nav.set(href.includes('?') ? href.split('?')[1] : '');
      },
      replace: (href: string) => nav.set(href.includes('?') ? href.split('?')[1] : ''),
      back: () => nav.set(''),
    }),
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
  };
});

import { EmailMailboxesPage } from '../EmailMailboxesPage';

const MIB = 1024 * 1024;
const BOX = {
  purpose: 'arconte',
  maxAttachments: 5,
  maxAttachmentBytes: 2 * MIB,
  platformMaxAttachments: 10,
  platformMaxAttachmentBytes: 4 * MIB,
};
const MAILBOXES: EmailMailboxDto[] = [
  { ...BOX, id: 'mb-1', key: 'facturas', name: 'Facturas de proveedores', aliasAddress: 'entrada+acme.facturas@mail.vantegrate.test' },
  { ...BOX, id: 'mb-2', key: 'remitos', name: 'Remitos', aliasAddress: 'entrada+acme.remitos@mail.vantegrate.test' },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  nav.set('');
  nav.pushes.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/arconte/settings') return json({ features: { EmailIntake: true } });
      if (/\/messages$/.test(url)) return json({ messages: [] });
      return json({ mailboxes: MAILBOXES, platformMaxAttachments: 10, platformMaxAttachmentBytes: 4 * MIB });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <EmailMailboxesPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

describe('EmailMailboxesPage URL (?casilla=<key>)', () => {
  it('opens the detail of a direct link', async () => {
    nav.set('casilla=remitos');
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Remitos' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Correo' }).getAttribute('href')).toBe('/setup/administracion/correo');
  });

  it('pushes ?casilla=<key> when a mailbox is opened and the back link clears it', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir casilla Remitos' }));
    expect(nav.pushes).toEqual(['/setup?casilla=remitos']);
    expect(await screen.findByRole('heading', { name: 'Remitos' })).toBeTruthy();

    expect(screen.getByRole('link', { name: 'Correo' }).getAttribute('href')).toBe('/setup/administracion/correo');
    act(() => nav.set(''));
    expect(await screen.findByRole('region', { name: 'Casillas' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Correo' })).toBeNull();
  });

  it('returns to the list when the browser navigates back (param removed)', async () => {
    nav.set('casilla=facturas');
    renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Facturas de proveedores' });
    act(() => nav.set(''));
    expect(await screen.findByRole('region', { name: 'Casillas' })).toBeTruthy();
  });

  it('shows the list with a non-blocking notice for an unknown key', async () => {
    nav.set('casilla=no-existe');
    renderPage();
    expect(await screen.findByRole('region', { name: 'Casillas' })).toBeTruthy();
    expect(await screen.findByText(/No encontramos esa casilla/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nueva casilla' })).toBeTruthy();
  });

  it('encodes the key in the pushed URL', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
    expect(nav.pushes[0]).toBe('/setup?casilla=facturas');
  });

  it('opens «Nueva casilla» as a full-height sheet on mobile', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Casillas' });
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    expect(screen.getByTestId('modal-shell-root').getAttribute('data-mobile-sheet')).toBe('true');
  });
});
