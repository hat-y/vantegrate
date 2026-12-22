// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BackendError } from '@/core/lib/errors/userError';
import { ToastProvider } from '@/core/components/ui/Toast';

const refresh = vi.fn();
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/setup',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));

const fetchMe = vi.fn();
vi.mock('@/core/auth/me', () => ({
  fetchMe: () => fetchMe(),
  requireSetupManage: async () => {},
  canChooseVantiosModels: () => false,
  canManageSetup: () => true,
  canReadVantiosConversations: () => false,
}));

const fail = vi.fn(async () => {
  throw new BackendError(500, { detail: 'db error: connection refused', code: 'INTERNAL' });
});
vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: () => fail(),
  backServerFetchLegacy: () => fail(),
}));
vi.mock('@/core/modules/chat/lib/chatClient', () => ({
  chatClient: {
    listConversations: () => fail(),
    listFoldersAdmin: () => fail(),
    listFolderRules: () => fail(),
  },
}));
vi.mock('@/core/lib/customObjectsAdmin', () => ({
  listAdminObjectsService: async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
  },
}));
const resolveNavigation = vi.fn(async () => []);
vi.mock('@/core/navigation/serverNavigation', () => ({
  resolveCustomNavigation: () => resolveNavigation(),
}));

import SetupItemPage from '../setup/[section]/[item]/page';
import ChatConsolePage from '../sellium/chat-console/page';
import CustomObjectsPage from '../admin/custom-objects/page';
import InicioPage from '../inicio/page';
import AccountPage from '../account/page';

beforeEach(() => {
  fetchMe.mockResolvedValue({
    kind: 'ok',
    modules: ['sellium-chat', 'arconte'],
    defaultAppSlug: null,
    user: { displayName: 'Ana', email: 'a@b.c', permissions: ['setup:manage'] },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  process.env.ASSISTANT_RUNTIME_TENANT_ID = 'acme';
  process.env.ASSISTANT_RUNTIME_BOT_ID = 'acme-web';
});
afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.unstubAllGlobals();
  delete process.env.ASSISTANT_RUNTIME_TENANT_ID;
  delete process.env.ASSISTANT_RUNTIME_BOT_ID;
});

function expectFailure(message: string) {
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain(message);
  expect(document.body.textContent).not.toMatch(
    /db error|refused|ECONNREFUSED|INTERNAL|permisos para|no está conectado|Todavía no hay|Aún no hay/i,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(refresh).toHaveBeenCalledTimes(1);
}

const setupItem = (section: string, item: string) =>
  SetupItemPage({
    params: Promise.resolve({ section, item }),
    searchParams: Promise.resolve({}),
  });

describe('a failed load is shown as a failure with «Reintentar»', () => {
  it.each([
    ['administracion', 'permission-sets', 'Ocurrió un error en el servidor.'],
    ['administracion', 'permission-set-groups', 'Ocurrió un error en el servidor.'],
    ['administracion', 'carpetas', 'Ocurrió un error en el servidor.'],
    ['agentes', 'general', 'Ocurrió un error en el servidor.'],
  ])('setup %s/%s', async (section, item) => {
    render(<ToastProvider>{await setupItem(section, item)}</ToastProvider>);
    expectFailure('Ocurrió un error en el servidor.');
  });

  it('chat console', async () => {
    render(await ChatConsolePage());
    expectFailure('Ocurrió un error en el servidor.');
  });

  it('custom objects', async () => {
    render(await CustomObjectsPage());
    expectFailure('No se pudieron listar los objetos.');
  });

  it.each([
    ['/inicio', InicioPage],
    ['/account', AccountPage],
  ])('%s throws to the error screen when the session cannot be read', async (_path, Page) => {
    fetchMe.mockResolvedValue({ kind: 'error' });
    await expect(Page()).rejects.toThrow('No se pudo cargar tu sesión.');
  });
});
