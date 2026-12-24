// @vitest-environment jsdom
// The Setup home: the summary of the company on a wide screen, the list of areas on a phone, and
// each box of the summaries on its own (loading, without permission, failed).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: '/setup' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => nav.pathname,
}));

const screenSize = vi.hoisted(() => ({ wide: true }));
vi.mock('../home/useShownOnWide', () => ({
  useShownOnWide: () => [() => undefined, screenSize.wide],
}));

import { SetupHome } from '../SetupHome';
import { AppsSummary } from '../home/AppsSummary';
import { CompanySummary } from '../home/CompanySummary';
import { setupSectionsFor } from '../../sections';
import { recordSetupVisit } from '@/core/tabs/setupRecents';
import { EMAIL_MAILBOX_PERMISSION } from '../../administracionSection';

type Reply = { status?: number; body?: unknown } | 'pending';

const COMPANY = {
  displayName: 'Bravik',
  slug: 'bravik',
  legalName: 'Bravik S.R.L.',
  taxId: '30-71234567-1',
  timezone: 'America/Argentina/Buenos_Aires',
  hasLogo: false,
};
const USERS = ['Lucía Gómez', 'Andrés Ruiz', 'Juan Pérez', 'María Fernández'].map((displayName, i) => ({
  id: `u${i}`,
  email: `u${i}@bravik.example`,
  displayName,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  ...(i === 0 ? { photoUrl: '/api/v1/users/u0/photo?v=1' } : {}),
}));

let replies: Record<string, Reply>;
const asked: string[] = [];

const BASE: Record<string, Reply> = {
  '/api/setup/settings/company': { body: COMPANY },
  '/api/setup/settings/currency': { body: { currency: 'ARS' } },
  '/api/setup/users': { body: { users: USERS } },
  '/api/setup/chat-folders': { body: { folders: [], unfiledCount: 0 } },
  '/api/arconte/documents': { body: { summary: { toReview: 5 }, documents: [] } },
  '/api/arconte/settings': { body: { features: { EmailIntake: true, WhatsAppIntake: true } } },
  '/api/arconte/insights': {
    body: { received: 48, read: 40, untouched: 30, series: [{ key: '2026-12-01', total: 3 }] },
  },
  '/api/setup/ai-usage': {
    body: { costMicroUsd: 0, uses: 0, unknownCostUses: 0, byDay: [], today: '2026-12-02', monthStart: '2026-12-01' },
  },
  '/api/sellium/panel': { body: { chat: { open: 12, needsHuman: 2 } } },
  '/api/setup/permission-sets': { body: [{ key: 'ventas', label: 'Vendedor' }] },
  '/api/setup/permission-sets/ventas/assignments': { body: { assignments: [{ userId: 'u0' }] } },
  '/api/setup/permission-set-groups': { body: { groups: [] } },
};

beforeEach(() => {
  localStorage.clear();
  replies = { ...BASE };
  asked.length = 0;
  screenSize.wide = true;
  vi.stubGlobal('fetch', (input: string) => {
    const path = String(input).split('?')[0];
    asked.push(path);
    const reply = replies[path] ?? { status: 404 };
    if (reply === 'pending') return new Promise<Response>(() => undefined);
    return Promise.resolve(new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
function account(modules: string[] = ['sellium-chat', 'arconte'], permissions: string[] = []) {
  return { sections: setupSectionsFor(modules, permissions), modules, permissions };
}
const box = (name: string) => screen.findByRole('region', { name });
const hrefs = (el: HTMLElement) => within(el).getAllByRole('link').map((a) => a.getAttribute('href'));

describe('Setup home on a phone', () => {
  beforeEach(() => {
    screenSize.wide = false;
  });

  it('is the list of areas and asks for nothing', () => {
    mount(<SetupHome {...account()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Configuración' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Resumen' }).getAttribute('href')).toBe('/setup/resumen');
    for (const area of ['Personas y acceso', 'Empresa', 'Aplicaciones']) {
      expect(screen.getByRole('button', { name: area }).getAttribute('aria-expanded')).toBe('false');
    }
    expect(screen.queryByRole('heading', { name: /Resumen de/ })).toBeNull();
    expect(asked).toEqual([]);
  });

  it('opens the area named by the address', () => {
    window.location.hash = '#arconte';
    mount(<SetupHome {...account()} />);
    expect(screen.getByRole('button', { name: 'Arconte' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: 'Alertas' })).toBeTruthy();
    window.location.hash = '';
  });

  it('has its own search, over what the caller may open', () => {
    mount(<SetupHome {...account()} />);
    const search = screen.getByRole('textbox', { name: 'Buscar un ajuste' });
    fireEvent.change(search, { target: { value: 'correo' } });
    expect(screen.queryByRole('link', { name: /^Correo/ })).toBeNull();
    fireEvent.change(search, { target: { value: 'moneda' } });
    expect(screen.getByRole('link', { name: /Datos de la empresa/ }).getAttribute('href')).toBe('/setup/administracion/empresa');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/setup/administracion/empresa');
    fireEvent.change(search, { target: { value: 'zzzz' } });
    expect(screen.getByText(/No hay elementos que coincidan con «zzzz»/)).toBeTruthy();
  });
});

describe('Summary of the company', () => {
  it('shows the data the API has, says what is not loaded and offers to edit it', async () => {
    mount(<SetupHome {...account()} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Resumen de Bravik' })).toBeTruthy();
    const panel = await box('Bravik');
    for (const text of ['Bravik S.R.L.', '30-71234567-1', 'Pesos · Buenos Aires', 'Sin cargar']) {
      expect(await within(panel).findByText(text)).toBeTruthy();
    }
    expect(within(panel).getByRole('link', { name: 'Editar datos' }).getAttribute('href')).toBe(
      '/setup/administracion/empresa',
    );
    expect(screen.queryByRole('heading', { name: 'Configuración' })).toBeNull();
  });

  it('lists what is waiting, each linking to where it is solved, and no zero rows', async () => {
    mount(<CompanySummary {...account()} />);
    const review = await box('Para revisar');
    await within(review).findByText('Documentos esperan a una persona');
    expect(within(review).getByText('Datos de la empresa sin cargar')).toBeTruthy();
    expect(within(review).getByText('Correo de soporte y sitio web')).toBeTruthy();
    expect(within(review).queryByText('Chats sin carpeta')).toBeNull();
    expect(hrefs(review)).toEqual(['/arconte/mesa-de-entrada', '/setup/administracion/empresa']);
  });

  it('counts the mailboxes that could not read, only for who may open Correo', async () => {
    replies['/api/setup/email-mailboxes'] = {
      body: { mailboxes: [{ id: 'm1', name: 'Facturas', imap: { enabled: true, lastError: 'x' } }] },
    };
    mount(<CompanySummary {...account(['sellium-chat'], [EMAIL_MAILBOX_PERMISSION])} />);
    expect(await screen.findByText('Casilla que no pudo leer el correo')).toBeTruthy();
    cleanup();
    asked.length = 0;
    mount(<CompanySummary {...account(['sellium-chat'])} />);
    await box('Para revisar');
    expect(asked).not.toContain('/api/setup/email-mailboxes');
  });

  it('names the active person who never signed in, and counts them when they are several', async () => {
    const person = (id: string, name: string, over = {}) => ({
      ...USERS[0], id, displayName: name, isActive: true, lastLoginAt: null, ...over,
    });
    const people = [
      person('n1', 'María Fernández'),
      person('n2', 'De baja', { isActive: false }),
      person('n3', 'Ya entró', { lastLoginAt: '2026-12-01T10:00:00Z' }),
    ];
    replies['/api/setup/users'] = { body: { users: people } };
    const { unmount } = mount(<CompanySummary {...account()} />);
    const one = await within(await box('Para revisar')).findByRole('link', { name: /Persona que nunca entró/ });
    expect(one.textContent).toContain('María Fernández');
    expect(one.getAttribute('href')).toContain('n1');
    unmount();

    replies['/api/setup/users'] = { body: { users: [...people, person('n4', 'Otra')] } };
    mount(<CompanySummary {...account()} />);
    const several = await within(await box('Para revisar')).findByRole('link', { name: /Personas que nunca entraron/ });
    expect(several.textContent).toContain('2');
    expect(several.getAttribute('href')).toBe('/setup/administracion/users');
  });

  it.each(['pending', { status: 500 }] as Reply[])('never says that nothing is waiting without knowing the people (%o)', async (people) => {
    replies['/api/setup/settings/company'] = {
      body: { ...COMPANY, supportEmail: 'a@b.c', website: 'bravik.example' },
    };
    replies['/api/setup/users'] = people;
    mount(<CompanySummary {...account(['sellium-chat'])} />);
    const review = await box('Para revisar');
    await vi.waitFor(() => expect(asked).toContain('/api/setup/chat-folders'));
    await new Promise((done) => setTimeout(done, 50));
    expect(within(review).queryByText('No hay nada pendiente.')).toBeNull();
  });

  it('says so briefly when nothing is waiting', async () => {
    replies['/api/setup/settings/company'] = {
      body: { ...COMPANY, supportEmail: 'a@b.c', website: 'bravik.example' },
    };
    mount(<CompanySummary {...account(['sellium-chat'])} />);
    expect(await within(await box('Para revisar')).findByText('No hay nada pendiente.')).toBeTruthy();
  });

  it('keeps a box loading on its own while the others show', async () => {
    replies['/api/setup/users'] = 'pending';
    mount(<CompanySummary {...account()} />);
    expect((await box('Personas')).querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(await screen.findByText('Documentos esperan a una persona')).toBeTruthy();
  });

  it('leaves out a box the caller may not read, and the figures of a refused app', async () => {
    replies['/api/setup/users'] = { status: 403 };
    replies['/api/arconte/documents'] = { status: 403 };
    replies['/api/arconte/settings'] = { status: 403 };
    mount(<CompanySummary {...account()} />);
    const apps = await box('Aplicaciones');
    await within(apps).findByText('Sellium');
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Personas' })).toBeNull());
    expect(within(apps).queryByText('Arconte')).toBeNull();
    expect(screen.queryByText('Documentos esperan a una persona')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('says what failed and retries, never showing a zero', async () => {
    replies['/api/setup/users'] = { status: 500 };
    replies['/api/arconte/documents'] = { status: 500 };
    mount(<CompanySummary {...account()} />);
    const people = await box('Personas');
    await within(people).findByText('No pudimos cargar las personas.');
    expect(await screen.findByText('No pudimos revisar todo.')).toBeTruthy();
    expect(screen.queryByText('Documentos esperan a una persona')).toBeNull();
    replies['/api/setup/users'] = BASE['/api/setup/users'];
    fireEvent.click(within(people).getByRole('button', { name: 'Reintentar' }));
    expect(await within(people).findByText('Lucía Gómez')).toBeTruthy();
  });

  it('shows up to three people with a link to all of them', async () => {
    mount(<CompanySummary {...account()} />);
    const people = await box('Personas');
    await within(people).findByText('Lucía Gómez');
    expect(within(people).queryByText('María Fernández')).toBeNull();
    expect(within(people).getByRole('link', { name: 'Ver las 4' }).getAttribute('href')).toBe(
      '/setup/administracion/users',
    );
    expect(within(people).getByText('AR')).toBeTruthy();
    expect([...people.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toContain('/api/users/u0/photo?v=1');
    // Each row leads to the person.
    expect(within(people).getByRole('link', { name: /Lucía Gómez/ }).getAttribute('href')).toBe(
      '/setup/administracion/users?usuario=u0',
    );
    // What they hold, and the address for who holds nothing.
    expect(await within(people).findByText('Vendedor')).toBeTruthy();
    expect(within(people).getByText('u1@bravik.example')).toBeTruthy();
  });

  it('shows the state of each licensed app and the link to their summary', async () => {
    mount(<CompanySummary {...account(['sellium-chat'])} />);
    const apps = await box('Aplicaciones');
    expect(within(apps).getByText('Sellium')).toBeTruthy();
    expect(within(apps).queryByText('Arconte')).toBeNull();
    expect(within(apps).queryByText('VantiOS')).toBeNull();
    expect(within(apps).getByRole('link', { name: 'Ver resumen' }).getAttribute('href')).toBe('/setup/aplicaciones');
  });

  it('lists the Setup pages entered in this browser that the caller can still open', async () => {
    recordSetupVisit('/setup/administracion/correo', Date.now() - 2000);
    recordSetupVisit('/setup/administracion/empresa', Date.now() - 1000);
    mount(<CompanySummary {...account()} />);
    const recent = await box('Entraste hace poco');
    expect(hrefs(recent)).toEqual(['/setup/administracion/empresa']);
    expect(within(recent).getByText('Empresa')).toBeTruthy();
    expect(within(recent).getByText(/^(Hoy|Ayer), \d{2}:\d{2}$/)).toBeTruthy();
  });
});

describe('Summary of the apps', () => {
  it('shows only figures that exist, of licensed apps', async () => {
    mount(<AppsSummary {...account()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Resumen de aplicaciones' })).toBeTruthy();
    expect(await screen.findByText('chats abiertos')).toBeTruthy();
    expect(screen.getByText('documentos en los últimos 30 días')).toBeTruthy();
    expect(screen.getByText('75 %')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: /Documentos por día/ })).toHaveLength(1);
    expect(screen.queryByText(/primera respuesta|conversaciones este mes|malas/)).toBeNull();
    expect(asked).not.toContain('/api/setup/vantios/usage');
  });

  const BOTH_READS = ['tool.chat-console-read:execute', 'tool.vantios-conversations:execute'];

  it('shows the month of each app with its figure, when the caller may read it', async () => {
    replies['/api/sellium/chat-month'] = {
      body: {
        monthStart: '2026-12-01',
        today: '2026-12-02',
        daysInMonth: 31,
        activity: { conversations: 218, byDay: [{ day: '2026-12-01', conversations: 218 }], byChannel: [] },
        firstResponse: { medianSeconds: 250, answered: 218, unanswered: 0 },
      },
    };
    replies['/api/setup/vantios/conversations/month'] = {
      body: {
        month: {
          monthStart: '2026-12-01',
          today: '2026-12-02',
          daysInMonth: 31,
          conversations: 214,
          markedDown: 0,
          withErrors: 0,
          byDay: [{ day: '2026-12-02', conversations: 214 }],
        },
      },
    };
    replies['/api/setup/vantios/usage'] = {
      body: {
        monthToDateCents: 0,
        budgetCents: 0,
        percent: 0,
        users: [{ userId: 'u0', tokens: 10, costMicroUsd: 1 }],
        byDay: [],
        today: '2026-12-02',
        monthStart: '2026-12-01',
      },
    };
    replies['/api/setup/vantios/settings'] = { body: { enabled: true } };
    mount(<AppsSummary {...account(['sellium-chat', 'vantios'], BOTH_READS)} />);
    expect(await screen.findByText('chats este mes')).toBeTruthy();
    expect(screen.getByText('218', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('4 min').closest('p')?.textContent).toBe('4 min primera respuesta');
    expect(screen.getByRole('img', { name: /Chats por día/ })).toBeTruthy();
    expect(await screen.findByText('conversaciones este mes')).toBeTruthy();
    expect(screen.getByText('214', { selector: 'span' })).toBeTruthy();
    expect((await screen.findByText('1 de 4')).closest('p')?.textContent).toBe('1 de 4 personas lo usaron');
    expect(screen.getByRole('img', { name: /Conversaciones por día/ })).toBeTruthy();
  });

  it('does not ask for chats or conversations the caller may not read', async () => {
    mount(<AppsSummary {...account(['sellium-chat', 'vantios'])} />);
    expect(await screen.findByText('chats abiertos')).toBeTruthy();
    expect(asked).not.toContain('/api/sellium/chat-month');
    expect(asked).not.toContain('/api/setup/vantios/conversations/month');
  });

  it('says a failed month and retries it, never a zero', async () => {
    replies['/api/sellium/chat-month'] = { status: 500 };
    mount(<AppsSummary {...account(['sellium-chat'], BOTH_READS)} />);
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.queryByText('chats este mes')).toBeNull();
  });

  it('shows the company spend of the month, linked to its page, and omits it when refused', async () => {
    replies['/api/setup/vantios/usage'] = {
      body: {
        users: [{ userId: 'u0', tokens: 10, costMicroUsd: 1 }],
        byDay: [{ day: '2026-12-01', costMicroUsd: 1, costCents: 1 }],
        today: '2026-12-02',
        monthStart: '2026-12-01',
      },
    };
    replies['/api/setup/ai-usage'] = {
      body: {
        costMicroUsd: 19_000_000,
        uses: 4,
        unknownCostUses: 2,
        byDay: [{ day: '2026-12-01', costMicroUsd: 1 }],
        generalCap: { capCents: 5000, warnAtPercent: 80, onLimit: 'degrade' },
        today: '2026-12-02',
        monthStart: '2026-12-01',
      },
    };
    replies['/api/setup/vantios/settings'] = { body: { enabled: false } };
    mount(<AppsSummary {...account(['vantios'])} />);
    const spend = await box('Consumo de todas las apps');
    expect(await within(spend).findByText('US$ 19,00 de US$ 50,00')).toBeTruthy();
    expect(within(spend).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('38');
    expect(within(spend).getByText('2 usos sin costo informado')).toBeTruthy();
    expect(hrefs(spend)).toEqual(['/setup/aplicaciones/consumo']);
    expect(await screen.findByText('persona lo usó este mes')).toBeTruthy();
    expect(await screen.findByText('1 de 4')).toBeTruthy();
    expect(await within(await box('Cómo están')).findByText('Apagado')).toBeTruthy();
    cleanup();
    replies['/api/setup/ai-usage'] = { status: 403 };
    mount(<AppsSummary {...account(['vantios'])} />);
    await within(await box('Cómo están')).findByText('Apagado');
    await vi.waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Consumo de todas las apps' })).toBeNull(),
    );
  });

  it('shows the spend without a cap and without VantiOS, with nothing that depends on a cap', async () => {
    replies['/api/setup/ai-usage'] = {
      body: { costMicroUsd: 2_500_000, uses: 3, unknownCostUses: 0, byDay: [], today: '2026-12-02', monthStart: '2026-12-01' },
    };
    mount(<AppsSummary {...account(['arconte'])} />);
    const spend = await box('Consumo de todas las apps');
    expect(await within(spend).findByText('US$ 2,50 este mes')).toBeTruthy();
    expect(within(spend).queryByRole('progressbar')).toBeNull();
    expect(spend.textContent).not.toContain('%');
  });
});
