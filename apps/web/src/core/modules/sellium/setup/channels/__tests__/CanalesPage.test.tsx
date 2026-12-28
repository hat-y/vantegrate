// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChannelLineDto, ChannelStepDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

/** The URL is the state of the page (`?canal=<id>`). */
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
  };
});
vi.mock('next/navigation', async () => {
  const React = await import('react');
  const go = (href: string) => nav.set(href.includes('?') ? href.split('?')[1]! : '');
  return {
    usePathname: () => '/setup/sellium/canales',
    useRouter: () => ({ push: go, replace: go, back: () => nav.set('') }),
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
  };
});

import { CanalesPage } from '../CanalesPage';

const line = (over: Partial<ChannelLineDto> = {}): ChannelLineDto => ({
  id: 'l1',
  channel: 'Whatsapp',
  provider: 'meta_cloud',
  externalLineId: '104582931177420',
  displayName: 'Ventas',
  isActive: true,
  accountId: '210934455820011',
  accessTokenCredential: 'meta_ventas',
  appSecretCredential: null,
  responder: 'assistant',
  state: 'working',
  connectionUnconfirmed: false,
  customerPhone: '+54 9 341 555-0142',
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  ...over,
});
const PENDING = line({ id: 'l2', displayName: 'Postventa', externalLineId: '999', state: 'pending', customerPhone: null });
const step = (name: string, result: string, reason?: ChannelStepDto['reason']): ChannelStepDto => ({
  step: name,
  result,
  reason,
});

let lines: ChannelLineDto[];
let calls: { method: string; url: string; body?: unknown }[];
/** Replies by `METHOD url`; a function may hold the answer back. */
let replies: Record<string, () => Response | Promise<Response>>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const listBody = () => ({
  encryptionEnabled: true,
  lines,
  credentials: [
    { kind: 'access_token', configured: false },
    { kind: 'app_secret', configured: true, fingerprint: 'zz99' },
    { kind: 'verify_token', configured: false },
  ],
  figures: lines.map((l) => ({
    lineId: l.id,
    lastCustomerMessageAt: l.id === 'l1' ? '2026-12-20T15:30:00Z' : null,
    conversationsThisMonth: l.id === 'l1' ? 7 : 0,
    answeredByAssistant: l.id === 'l1' ? 4 : 0,
    answeredByPerson: l.id === 'l1' ? 2 : 0,
    unanswered: l.id === 'l1' ? 1 : 0,
  })),
});

const CREDENTIALS = [
  { provider: 'meta_ventas', label: 'Meta · Ventas', authType: 'bearer', configured: true, last4: 'ab12' },
  { provider: 'meta_otra', label: 'Meta · Otra', authType: 'bearer', configured: true },
  { provider: 'correo', label: 'Correo IMAP', authType: 'basic', configured: true },
  { provider: 'vacia', label: 'Sin clave', authType: 'bearer', configured: false },
];

beforeEach(() => {
  lines = [];
  calls = [];
  replies = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const reply = replies[`${method} ${url}`];
      if (reply) return reply();
      if (url === '/api/setup/channels') return json(listBody());
      if (url === '/api/setup/external-credentials') return json({ credentials: CREDENTIALS });
      if (url.includes('/messages')) {
        return json({
          messages: [
            { id: 'm1', conversationId: 'c1', sender: 'Lucía', text: '¿Tienen stock?', at: '2026-12-20T15:30:00Z', answeredBy: 'person' },
          ],
        });
      }
      if (url === '/api/setup/channels/lines' && method === 'POST') {
        const sent = JSON.parse(String(init?.body)) as { displayName: string; externalLineId: string };
        const created = line({ ...sent, id: 'new', state: 'pending', accountId: null, accessTokenCredential: null, customerPhone: null });
        lines = [...lines, created];
        return json(created, 201);
      }
      if (method === 'PATCH') {
        const id = url.split('/').pop();
        const patch = JSON.parse(String(init?.body)) as Partial<ChannelLineDto>;
        lines = lines.map((l) => (l.id === id ? { ...l, ...patch } : l));
        return json(lines.find((l) => l.id === id));
      }
      return json({ error: 'sin respuesta' }, 500);
    }),
  );
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(() => {
  nav.set('');
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage(props: { canUseKeys?: boolean; canReadMessages?: boolean } = {}) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <CanalesPage canUseKeys canReadMessages {...props} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const openChannel = async (name = 'Ventas') => {
  fireEvent.click((await screen.findAllByRole('button', { name: `Abrir canal ${name}` }))[0]!);
  await screen.findByRole('heading', { level: 1, name });
};
const press = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name });
const posts = (suffix: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix));
const operationUrl = (op: string, id = 'l2') => `POST /api/setup/channels/lines/${id}/${op}`;
const answer = (steps: ChannelStepDto[], over: ChannelLineDto) => () => json({ steps, line: over });

describe('Canales: the list', () => {
  it('says it is loading, then lists each channel with its real state', async () => {
    lines = [
      line(),
      PENDING,
      line({ id: 'l3', displayName: 'Vieja', externalLineId: '3', isActive: false, state: 'pending' }),
      line({ id: 'l4', displayName: 'Caída', externalLineId: '4', state: 'rejected' }),
      line({ id: 'l5', displayName: 'Sitio', channel: 'Web', externalLineId: 'w', state: 'pending', customerPhone: null }),
    ];
    renderPage();
    expect(screen.getByText('Cargando canales…')).toBeTruthy();
    const table = await screen.findByRole('table');
    const row = (name: string) =>
      within(table).getByRole('button', { name: `Abrir canal ${name}` }).closest('tr')!.textContent;
    expect(row('Ventas')).toContain('Funcionando');
    expect(row('Postventa')).toContain('Falta conectar');
    expect(row('Vieja')).toContain('Desconectado');
    expect(row('Caída')).toContain('No puede contestar');
    expect(row('Sitio')).toContain('Chat web');
  });

  it('has an empty state, a refusal, a failure with retry and a note for an unknown channel', async () => {
    renderPage();
    expect(await screen.findByText('Todavía no hay canales')).toBeTruthy();
    cleanup();

    replies['GET /api/setup/channels'] = () => json({ code: 'FORBIDDEN' }, 403);
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso');
    expect(screen.queryByRole('button', { name: 'Nuevo canal' })).toBeNull();
    cleanup();

    replies['GET /api/setup/channels'] = () => json({}, 500);
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar los canales.');
    delete replies['GET /api/setup/channels'];
    lines = [line()];
    press('Reintentar');
    expect(await screen.findByRole('table')).toBeTruthy();

    act(() => nav.set('canal=nada'));
    expect(screen.getByText(/No encontramos ese canal/)).toBeTruthy();
  });

  it('creates a WhatsApp channel with its number identifier; the types still to come are not offered', async () => {
    renderPage();
    await screen.findByText('Todavía no hay canales');
    press('Nuevo canal');
    const box = await dialog('Nuevo canal');
    const options = within(box).getAllByRole<HTMLOptionElement>('option');
    expect(options.filter((o) => !o.disabled).map((o) => o.textContent)).toEqual(['WhatsApp', 'Chat web']);
    expect(options.map((o) => o.textContent)).toContain('Email (próximamente)');

    press('Crear canal', box);
    expect(within(box).getByText('El nombre es obligatorio.')).toBeTruthy();
    expect(within(box).getByText('Son solo números.')).toBeTruthy();
    expect(posts('/lines')).toHaveLength(0);

    fireEvent.change(within(box).getByLabelText('Nombre'), { target: { value: ' Ventas Sur ' } });
    fireEvent.change(within(box).getByLabelText('Identificador del número'), { target: { value: '555' } });
    replies['POST /api/setup/channels/lines'] = () => json({ code: 'DUPLICATE_CHANNEL_LINE' }, 409);
    press('Crear canal', box);
    expect(await within(box).findByText('Ese número ya está registrado en un canal.')).toBeTruthy();

    delete replies['POST /api/setup/channels/lines'];
    press('Crear canal', box);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ventas Sur' })).toBeTruthy();
    expect(posts('/lines').at(-1)!.body).toEqual({ channel: 'Whatsapp', displayName: 'Ventas Sur', externalLineId: '555' });
  });
});

describe('Canales: connecting', () => {
  it('opens what is missing first and only then asks before connecting', async () => {
    lines = [line({ ...PENDING, accountId: null })];
    renderPage();
    await openChannel('Postventa');
    press('Conectar');
    expect(await dialog('Número y cuenta')).toBeTruthy();
    expect(posts('/connect')).toHaveLength(0);
  });

  it('warns, shows it is busy, keeps the window and shows each step', async () => {
    lines = [PENDING];
    let release!: (value: Response) => void;
    replies[operationUrl('connect')] = () => new Promise<Response>((r) => (release = r));
    renderPage();
    await openChannel('Postventa');
    press('Conectar');
    const confirm = await dialog('Conectar «Postventa»');
    expect(confirm.textContent).toContain('Si otro sistema usa este número, va a dejar de recibir sus mensajes.');
    press('Conectar', confirm);

    const box = await dialog('Conectar canal');
    expect(box.textContent).toContain('Conectando…');
    expect(within(box).getByRole<HTMLButtonElement>('button', { name: 'Listo' }).disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Conectar canal' })).toBeTruthy();

    const connected = { ...PENDING, state: 'working' };
    lines = [connected];
    await act(async () =>
      release(json({ steps: [step('key', 'ok'), step('number', 'ok'), step('subscription', 'ok'), step('address', 'ok')], line: connected })),
    );
    expect(await within(box).findByText('Quedó configurado.')).toBeTruthy();
    // The badge of the page and the row of the connection.
    expect(screen.getAllByText('Funcionando')).toHaveLength(2);
    expect(posts('/connect')).toHaveLength(1);
  });

  it('says why a step failed and offers to connect by hand', async () => {
    lines = [PENDING];
    replies[operationUrl('connect')] = answer(
      [step('key', 'failed', 'key_rejected' as ChannelStepDto['reason']), step('number', 'pending')],
      PENDING,
    );
    renderPage();
    await openChannel('Postventa');
    press('Conectar');
    press('Conectar', await dialog(/Conectar «/));
    const box = await dialog('Conectar canal');
    expect(await within(box).findByText('Meta rechazó la clave. Puede haber vencido: elegí otra.')).toBeTruthy();
    expect(within(box).getByText('Se revisa cuando pasa lo anterior.')).toBeTruthy();
    expect(within(box).getByRole('button', { name: 'Conectarlo a mano' })).toBeTruthy();
  });

  it('says an unconfirmed connection may already receive and «Probar de nuevo» runs the test', async () => {
    lines = [PENDING];
    replies[operationUrl('connect')] = answer(
      [step('key', 'ok'), step('address', 'failed', 'unconfirmed' as ChannelStepDto['reason'])],
      PENDING,
    );
    replies[operationUrl('test')] = answer([step('firstMessage', 'pending')], PENDING);
    renderPage();
    await openChannel('Postventa');
    press('Conectar');
    press('Conectar', await dialog(/Conectar «/));
    const box = await dialog('Conectar canal');
    expect(await within(box).findByText(/La conexión quedó sin confirmar: puede que los mensajes ya estén llegando/)).toBeTruthy();
    press('Probar de nuevo', box);
    const test = await dialog('Probar conexión');
    expect(await within(test).findByText('Escribile desde tu celular para probarlo.')).toBeTruthy();
    expect(posts('/test')).toHaveLength(1);
  });

  it.each([
    ['busy', 409, { code: 'CHANNEL_LINE_BUSY' }, 'Ya hay una operación en curso'],
    ['unavailable', 503, {}, 'El servidor no está disponible'],
    ['timeout', 504, {}, 'no sabemos si quedó hecho'],
  ])('has its own words when the server is %s', async (_name, status, body, text) => {
    lines = [PENDING];
    replies[operationUrl('connect')] = () => json(body, status);
    renderPage();
    await openChannel('Postventa');
    press('Conectar');
    press('Conectar', await dialog(/Conectar «/));
    const box = await dialog('Conectar canal');
    expect((await within(box).findByRole('alert')).textContent).toContain(text);
  });

  it('shows the address and the word once, and forgets them when the window closes', async () => {
    lines = [PENDING];
    replies[operationUrl('test')] = answer([step('address', 'failed', 'not_ours' as ChannelStepDto['reason'])], PENDING);
    replies[operationUrl('manual')] = () =>
      json({ address: 'https://acme.example.test/webhooks/meta/acme', verifyToken: 'palabra-unica-123', line: PENDING });
    renderPage();
    await openChannel('Postventa');
    press(/^Conexión/);
    press('Conectarlo a mano', await dialog('Probar conexión'));
    // The same warning as before connecting; nothing is created until it is accepted.
    let warning = await dialog('Conectarlo a mano');
    expect(warning.textContent).toContain('Si otro sistema usa este número, va a dejar de recibir sus mensajes.');
    expect(warning.textContent).not.toContain('palabra-unica-123');
    press('Cancelar', warning);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts('/manual')).toHaveLength(0);
    press(/^Conexión/);
    press('Conectarlo a mano', await dialog('Probar conexión'));
    warning = await dialog('Conectarlo a mano');
    press('Continuar', warning);
    const box = await dialog('Conectarlo a mano');
    expect(await within(box).findByText('palabra-unica-123')).toBeTruthy();
    expect(box.textContent).toContain('La palabra se muestra una sola vez');
    fireEvent.click(within(box).getByRole('button', { name: 'Copiar la palabra de verificación' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('palabra-unica-123');
    press('Listo', box);
    expect(document.body.textContent).not.toContain('palabra-unica-123');
  });
});

describe('Canales: an unconfirmed connection', () => {
  const unconfirmed = () => line({ ...PENDING, connectionUnconfirmed: true });

  it('keeps being said in the list and on the page, with the test at hand', async () => {
    lines = [unconfirmed()];
    replies[operationUrl('test')] = answer([step('firstMessage', 'pending')], unconfirmed());
    renderPage();
    const table = await screen.findByRole('table');
    expect(table.textContent).toContain('Sin confirmar');
    expect(table.textContent).not.toContain('Falta conectar');
    await openChannel('Postventa');
    expect(screen.getByText(/La conexión quedó sin confirmar: puede que los mensajes ya estén llegando/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar' })).toBeNull();
    press('Probar conexión');
    expect(await dialog('Probar conexión')).toBeTruthy();
    expect(posts('/test')).toHaveLength(1);
  });

  it('cannot be tested without the credentials grant', async () => {
    lines = [unconfirmed()];
    renderPage({ canUseKeys: false });
    await openChannel('Postventa');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Probar conexión' }).disabled).toBe(true);
  });
});

describe('Canales: keys and permissions', () => {
  it('says why a new channel cannot be created without the credentials grant when it would receive', async () => {
    renderPage({ canUseKeys: false });
    await screen.findByText('Todavía no hay canales');
    press('Nuevo canal');
    const box = await dialog('Nuevo canal');
    expect(box.textContent).toContain('necesitás permiso sobre las credenciales externas');
    expect(within(box).getByRole<HTMLButtonElement>('button', { name: 'Crear canal' }).disabled).toBe(true);
  });

  it('offers only one-secret stored credentials, says who shares the key, and sends only its name', async () => {
    lines = [line(), line({ id: 'l2', displayName: 'Postventa', externalLineId: '999' })];
    renderPage();
    await openChannel();
    press(/^Clave de acceso/);
    const box = await dialog('Clave de acceso');
    await within(box).findByRole('option', { name: 'Meta · Ventas' });
    expect(within(box).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Elegí una credencial',
      'Meta · Ventas',
      'Meta · Otra',
    ]);
    expect(within(box).getByRole<HTMLSelectElement>('combobox').value).toBe('meta_ventas');
    expect(box.textContent).toContain('También la usa «Postventa»');
    expect(within(box).getByRole('link', { name: 'Ir a Credenciales externas' })).toBeTruthy();

    fireEvent.change(within(box).getByRole('combobox'), { target: { value: 'meta_otra' } });
    press('Guardar cambios', box);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ accessTokenCredential: 'meta_otra' });
    expect(document.body.textContent).not.toMatch(/ab12|zz99/);
  });

  it('shows a rejected field at the field', async () => {
    lines = [line()];
    replies['PATCH /api/setup/channels/lines/l1'] = () =>
      json({ code: 'VALIDATION_ERROR', errors: [{ pointer: '/accountId', detail: 'La cuenta no es válida.' }] }, 400);
    renderPage();
    await openChannel();
    press(/^Cuenta de WhatsApp/);
    const box = await dialog('Número y cuenta');
    fireEvent.change(within(box).getByLabelText('Identificador de la cuenta de WhatsApp'), { target: { value: '1' } });
    press('Guardar cambios', box);
    expect(await within(box).findByText('La cuenta no es válida.')).toBeTruthy();
  });

  it('without the credentials grant shows keys and operations but none can be used', async () => {
    lines = [line(), PENDING];
    renderPage({ canUseKeys: false });
    await openChannel();
    expect(screen.getByText('Clave de acceso')).toBeTruthy();
    for (const name of [/^Clave de acceso/, /^Secreto de la app/, /^Conexión/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Desconectar canal' }).disabled).toBe(true);
    expect(screen.getByText(/necesitás permiso sobre las credenciales\s+externas/)).toBeTruthy();
    act(() => nav.set('canal=l2'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Conectar' }).disabled).toBe(true);
    expect(calls.some((c) => c.url.includes('external-credentials'))).toBe(false);
  });
});

describe('Canales: messages and disconnecting', () => {
  it('shows the figures and, with console access, the latest messages', async () => {
    lines = [line()];
    renderPage();
    await openChannel();
    expect(await screen.findByText('¿Tienen stock?')).toBeTruthy();
    const summary = screen.getByRole('region', { name: '+54 9 341 555-0142' });
    expect(summary.textContent).toContain('Conversaciones este mes7');
    expect(summary.textContent).toContain('Sin respuesta1');
    expect(screen.getByRole('region', { name: 'Qué pasó este mes' }).textContent).toContain('Contestó el asistente');
  });

  it('«Ver todos» shows the latest ones, asking for as many as the server gives', async () => {
    lines = [line()];
    renderPage();
    await openChannel();
    press('Ver todos', await screen.findByRole('region', { name: 'Últimos mensajes' }));
    const box = await dialog('Últimos mensajes');
    expect(box.textContent).toContain('Los más recientes de «Ventas», hasta 50');
    expect(calls.filter((c) => c.url.includes('/messages')).map((c) => c.url)).toEqual([
      '/api/setup/channels/lines/l1/messages?limit=50',
    ]);
  });

  it('without console access does not ask for them', async () => {
    lines = [line()];
    renderPage({ canReadMessages: false });
    await openChannel();
    expect(screen.getByText('Para verlos necesitás acceso a la consola de chat.')).toBeTruthy();
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false);
  });

  it.each([
    ['done', [step('line', 'ok'), step('address', 'ok')], 'Canal desconectado.'],
    [
      'unconfirmed',
      [step('line', 'ok'), step('address', 'failed', 'unconfirmed' as ChannelStepDto['reason'])],
      'No pudimos confirmar que Meta haya dejado de mandar sus mensajes',
    ],
  ])('disconnecting (%s) keeps the channel listed as «Desconectado»', async (_name, steps, text) => {
    lines = [line()];
    replies[operationUrl('disconnect', 'l1')] = () => {
      lines = [line({ isActive: false, state: 'pending' })];
      return json({ steps, line: lines[0] });
    };
    renderPage();
    await openChannel();
    press('Desconectar canal');
    const confirm = await dialog('Desconectar «Ventas»');
    expect(confirm.textContent).toContain('Queda en la lista como «Desconectado»');
    press('Desconectar', confirm);
    expect(await screen.findByText(new RegExp(text))).toBeTruthy();
    expect(screen.getAllByText('Desconectado')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Conectar' })).toBeTruthy();
  });
});
