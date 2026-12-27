// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => router }));

import { VantiosChat } from '../VantiosChat';
import { PREFS_KEY } from '../prefs';

const enc = new TextEncoder();

function frame(id: number, event: string, data: unknown): string {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A live SSE body the test writes to, like the network would. */
function liveStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    body,
    push: (text: string) => controller.enqueue(enc.encode(text)),
    close: () => controller.close(),
    fail: () => controller.error(new TypeError('network error')),
    abort: () => controller.error(new DOMException('The operation was aborted.', 'AbortError')),
  };
}

type Live = ReturnType<typeof liveStream>;
interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal | null;
}

let calls: Call[];
let streams: Live[]; // answers to run / resume requests, in order
let actionStatus = 200;
let actionBody: object = {};
let threadList: { status: number; body?: unknown };

function installFetch() {
  calls = [];
  streams = [];
  actionStatus = 200;
  actionBody = {};
  threadList = { status: 404 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      calls.push({
        url,
        method,
        headers: (init.headers ?? {}) as Record<string, string>,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        signal: init.signal,
      });
      if (url === '/api/ai/threads' && method === 'POST') {
        return new Response(JSON.stringify({ id: 't1' }), { status: 201 });
      }
      if (url === '/api/ai/threads' && method === 'GET') {
        return new Response(JSON.stringify(threadList.body ?? {}), { status: threadList.status });
      }
      if (/\/api\/ai\/threads\/t1\/runs(\/r1)?$/.test(url)) {
        const live = streams.shift();
        if (!live) throw new Error('no stream queued');
        // Like a real fetch: aborting the request errors the body stream.
        init.signal?.addEventListener('abort', live.abort, { once: true });
        return new Response(live.body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream', 'x-run-id': 'r1' },
        });
      }
      if (/\/api\/ai\/actions\/[^/]+\/(confirm|reject)$/.test(url)) {
        return new Response(JSON.stringify(actionBody), { status: actionStatus });
      }
      return new Response('{}', { status: 404 });
    }),
  );
}

function queueStream(): Live {
  const live = liveStream();
  streams.push(live);
  return live;
}

const textarea = () => screen.getByLabelText('Mensaje para VantiOS') as HTMLTextAreaElement;

async function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
  await screen.findByRole('complementary', { name: 'VantiOS' });
}

async function ask(text: string) {
  fireEvent.change(textarea(), { target: { value: text } });
  fireEvent.keyDown(textarea(), { key: 'Enter' });
  await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0));
}

const runCalls = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/runs'));

beforeEach(() => {
  installFetch();
  window.localStorage.clear();
  window.sessionStorage.clear();
  seedNavigationForTests([
    createNavApp({
      id: 'arconte',
      label: 'Arconte',
      icon: 'arconte',
      tabs: [{ id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' }],
    }),
  ]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

describe('VantiosChat open / close', () => {
  it('toggles with ⌘J and Ctrl+J, closes with Esc, and moves focus to the composer and back', async () => {
    render(<VantiosChat username="Lucía Fernández" />);
    const fab = screen.getByRole('button', { name: 'Abrir VantiOS' });
    expect(screen.queryByRole('complementary', { name: 'VantiOS' })).toBeNull();
    // S19b: the button is outside the chat, so it carries the static mark of the favicon.
    const fabMark = fab.querySelector('svg.vantios-logo');
    expect(fabMark?.getAttribute('aria-hidden')).toBe('true');
    expect(fab.querySelector('img')).toBeNull();
    expect(fab.querySelector('.vantios-mark, .vantios-mark-arc')).toBeNull();

    fab.focus();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await screen.findByRole('complementary', { name: 'VantiOS' });
    expect(document.documentElement.getAttribute('data-vantios-docked')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(textarea()));

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'VantiOS' })).toBeNull());
    expect(document.documentElement.hasAttribute('data-vantios-docked')).toBe(false);
    expect(document.activeElement).toBe(fab);

    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await screen.findByRole('complementary', { name: 'VantiOS' });
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'VantiOS' })).toBeNull());
  });

  it('shows the real app and view in the header and three suggestions that start a run', async () => {
    render(<VantiosChat username="Lucía Fernández" />);
    await openPanel();
    const panel = screen.getByRole('complementary', { name: 'VantiOS' });
    expect(within(panel).getByText('Hola, Lucía')).toBeTruthy();
    // The welcome has no big logo: only the header mark is in the panel.
    expect(panel.querySelectorAll('.vantios-welcome svg.vantios-mark')).toHaveLength(0);
    expect(panel.querySelectorAll('img[src*="vdelogo"]')).toHaveLength(0);
    const headerMark = panel.querySelector('svg.vantios-mark');
    expect(headerMark?.getAttribute('aria-hidden')).toBe('true');
    expect(headerMark?.querySelector('.vantios-mark-arc')).toBeTruthy();
    expect(within(panel).getAllByText('Arconte · Mesa de entrada').length).toBeGreaterThan(0);
    const suggestions = within(panel).getAllByRole('button', { name: /\?|Resumí/ }).filter((b) =>
      b.className.includes('vantios-sug'),
    );
    expect(suggestions).toHaveLength(3);
    const live = queueStream();
    fireEvent.click(suggestions[1]);
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect((runCalls()[0].body as { text: string }).text).toBe('Resumí lo que queda pendiente de aprobar');
    live.push(frame(1, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
  });

  it('shows the user initial, or the photo when there is one', async () => {
    const { rerender } = render(<VantiosChat username="lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('hola');
    expect(screen.getByTestId('vantios-user-avatar').textContent).toBe('L');
    rerender(<VantiosChat username="lucía" avatarUrl="/api/v1/users/u1/photo?v=1" />);
    expect(screen.getByTestId('vantios-user-avatar').querySelector('img')?.getAttribute('src')).toBe('/api/users/u1/photo?v=1');
    expect(screen.getByTestId('vantios-user-avatar').querySelector('img')).toBeTruthy();
    live.push(frame(1, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
  });
});

describe('VantiosChat streaming', () => {
  it('renders deltas progressively, shows tool steps, then folds them into a summary', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('¿Qué hay hoy?');
    await waitFor(() => expect(runCalls()).toHaveLength(1));

    live.push(frame(1, 'TOOL_CALL_START', { call_id: 'c1', tool: 'arconte.list_docs', label: 'Revisando documentos' }));
    const step = await screen.findByText('Revisando documentos');
    expect(step.closest('li')?.getAttribute('data-status')).toBe('running');

    live.push(
      frame(2, 'TOOL_CALL_RESULT', { call_id: 'c1', status: 'ok', duration_ms: 600, summary: '4 documentos' }),
    );
    await waitFor(() => expect(step.closest('li')?.getAttribute('data-status')).toBe('ok'));
    expect(within(step.closest('li') as HTMLElement).getByText('600 ms')).toBeTruthy();

    live.push(frame(3, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Hay ' }));
    await screen.findByText(/Hay/);
    live.push(frame(4, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: '4 documentos.' }));
    await screen.findByText('Hay 4 documentos.');
    expect(screen.getByTestId('vantios-message-assistant').getAttribute('aria-busy')).toBe('true');

    live.push(frame(5, 'RUN_FINISHED', { message_id: 'm1', model: 'x', latency_ms: 900 }));
    live.close();
    const summary = await screen.findByText('Usó 1 herramienta · 0,6 s');
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText('Revisando documentos')).toBeTruthy();
    expect(within(details).queryByText('arconte.list_docs')).toBeNull();
    expect(screen.getByTestId('vantios-message-assistant').getAttribute('aria-busy')).toBe('false');
    expect(screen.getByRole('button', { name: 'Copiar respuesta' })).toBeTruthy();
  });

  it('touches only the message that is streaming: finished messages keep their DOM untouched', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const first = queueStream();
    await ask('uno');
    first.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Respuesta uno' }));
    first.push(frame(2, 'RUN_FINISHED', { message_id: 'm1', model: 'x', latency_ms: 1 }));
    first.close();
    await screen.findByText('Respuesta uno');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy());

    const history = screen.getAllByTestId('vantios-message-assistant')[0];
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(history, { subtree: true, childList: true, characterData: true, attributes: true });

    const second = queueStream();
    await ask('dos');
    second.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm2', delta: 'Respuesta ' }));
    await screen.findByText('Respuesta');
    second.push(frame(2, 'TEXT_MESSAGE_DELTA', { message_id: 'm2', delta: 'dos' }));
    await screen.findByText('Respuesta dos');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(screen.getAllByTestId('vantios-message-assistant')[0]).toBe(history);
    expect(observer.takeRecords().length + mutations.length).toBe(0);
    observer.disconnect();
    second.push(frame(3, 'RUN_FINISHED', { message_id: 'm2', model: 'x', latency_ms: 1 }));
    second.close();
  });

  it('Stop aborts the request, keeps the partial text and gives the composer back', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('largo');
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    live.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Empiezo a' }));
    await screen.findByText(/Empiezo a/);

    expect(runCalls()[0].signal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Detener respuesta' }));
    await screen.findByText('Respuesta detenida.');
    expect(runCalls()[0].signal?.aborted).toBe(true);
    expect(screen.getByText(/Empiezo a/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy();
  });

  it('resumes once with Last-Event-ID when the connection drops mid-run', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const first = queueStream();
    await ask('cortate');
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    first.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Hola' }));
    first.push(frame(2, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: ',' }));
    await screen.findByText('Hola,');

    const second = queueStream();
    first.fail();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/threads/t1/runs/r1')).toBe(true));
    const resume = calls.find((c) => c.url === '/api/ai/threads/t1/runs/r1')!;
    expect(resume.method).toBe('GET');
    expect(resume.headers['Last-Event-ID']).toBe('2');

    second.push(frame(3, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: ' mundo' }));
    second.push(frame(4, 'RUN_FINISHED', { message_id: 'm1', model: 'x', latency_ms: 1 }));
    second.close();
    await screen.findByText('Hola, mundo');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after a second drop keeps the partial text and offers Retomar, which resumes from the last event', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const first = queueStream();
    await ask('dos cortes');
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    first.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Quedan 4 documentos' }));
    await screen.findByText(/Quedan 4/);
    const retry = queueStream();
    first.fail();
    await waitFor(() => expect(streams).toHaveLength(0));
    retry.fail();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Se cortó la conexión. Lo que ya llegó quedó guardado.');
    expect(screen.getByText(/Quedan 4 documentos/)).toBeTruthy();

    const third = queueStream();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retomar' }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/runs/r1'))).toHaveLength(2));
    expect(calls.filter((c) => c.url.endsWith('/runs/r1')).pop()!.headers['Last-Event-ID']).toBe('1');
    third.push(frame(2, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: ' urgentes.' }));
    third.push(frame(3, 'RUN_FINISHED', { message_id: 'm1', model: 'x', latency_ms: 1 }));
    third.close();
    await screen.findByText('Quedan 4 documentos urgentes.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows RUN_ERROR inline without Retomar when it is not retryable', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('pregunta');
    live.push(frame(1, 'TEXT_MESSAGE_DELTA', { message_id: 'm1', delta: 'Parcial' }));
    live.push(frame(2, 'RUN_ERROR', { code: 'QUOTA', message: 'Se agotó el cupo del mes.', retryable: false }));
    live.close();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Se agotó el cupo del mes.');
    expect(within(alert).queryByRole('button', { name: 'Retomar' })).toBeNull();
    expect(screen.getByText('Parcial')).toBeTruthy();
  });
});

describe('VantiosChat context and composer', () => {
  it('sends the view as context, and "null" once the chip is removed', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const one = queueStream();
    await ask('con contexto');
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect((runCalls()[0].body as { context: unknown }).context).toEqual({
      app: 'arconte',
      tab: 'mesa',
      componentKey: 'ArconteMesaPage',
    });
    one.push(frame(1, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    one.close();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Quitar el contexto de Arconte · Mesa de entrada' }));
    expect(screen.getByText('Todo VantegrateOS')).toBeTruthy();
    const two = queueStream();
    await ask('sin contexto');
    await waitFor(() => expect(runCalls()).toHaveLength(2));
    expect((runCalls()[1].body as { context: unknown }).context).toBeNull();
    two.push(frame(1, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    two.close();
  });

  it('Enter sends, Shift+Enter and IME composition do not', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    queueStream();
    fireEvent.change(textarea(), { target: { value: 'hola' } });
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(textarea(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(textarea(), { key: 'Enter', keyCode: 229 });
    expect(runCalls()).toHaveLength(0);
    expect(textarea().value).toBe('hola');
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(textarea().value).toBe('');
  });

  it('renders no attach button unless the backend enables attachments (here it cannot be read), and no microphone yet', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    expect(screen.queryByRole('button', { name: /adjuntar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /nota de voz|micr/i })).toBeNull();
    expect(screen.getByText('VantiOS puede equivocarse. Revisá antes de aprobar.')).toBeTruthy();
  });
});

describe('VantiosChat confirmation card', () => {
  async function withConfirmation() {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('Aprobá el DOC-104');
    live.push(
      frame(1, 'ACTION_CONFIRM_REQUIRED', {
        pending_action_id: 'act-1',
        tool: 'arconte.approve_doc',
        title: 'Aprobar DOC-2026-104',
        summary: 'Norte Logística S.A. · $ 412.500,00',
      }),
    );
    live.push(frame(2, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
    return screen.findByRole('region', { name: 'Confirmar acción' });
  }

  it('shows a proposal in parts instead of its text', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('Cargá el pedido');
    live.push(
      frame(1, 'ACTION_CONFIRM_REQUIRED', {
        pending_action_id: 'act-2',
        tool: 'orders.write',
        title: 'Cambiar los productos del pedido ORD-1',
        summary: 'texto para quien solo lee texto',
        card: {
          client: 'Lucía Gómez',
          lines: [
            { name: 'Taladro', quantity: 2, unitPrice: '$ 10,00', subtotal: '$ 20,00' },
            { change: 'changed', name: 'Mecha', quantity: 3, was: 1 },
            { change: 'removed', name: 'Lima', quantity: 1 },
          ],
          totalBefore: '$ 5,00',
          total: '$ 20,00',
          notices: ['Falta stock de Taladro: hay 1 y se piden 2.'],
          fields: [
            { name: 'Forma de pago', value: 'Efectivo' },
            { name: 'Precio', before: '$ 1,00', value: '$ 2,00' },
          ],
        },
      }),
    );
    live.push(frame(2, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
    const card = await screen.findByRole('region', { name: 'Confirmar acción' });
    expect(within(card).queryByText('texto para quien solo lee texto')).toBeNull();
    expect(within(card).getByText('Lucía Gómez')).toBeTruthy();
    const lines = within(within(card).getByRole('list', { name: 'Productos' })).getAllByRole(
      'listitem',
    );
    expect(lines.map((li) => li.textContent?.replaceAll('\u00a0', ' '))).toEqual([
      '2 × Taladro$ 10,00 c/u$ 20,00',
      'Cambia3 × Mechaantes 1',
      'Se quita1 × Lima',
    ]);
    const note = within(card).getByRole('note');
    expect(note.textContent).toBe('Falta stock de Taladro: hay 1 y se piden 2.');
    expect(note.querySelector('svg')).toBeTruthy();
    const terms = within(card).getAllByRole('term').map((t) => t.textContent);
    expect(terms).toEqual(['Cliente', 'Total', 'Forma de pago', 'Precio']);
    const values = within(card)
      .getAllByRole('definition')
      .map((d) => d.textContent?.replaceAll('\u00a0', ' '));
    expect(values).toEqual(['Lucía Gómez', 'antes $ 5,00$ 20,00', 'Efectivo', '$ 1,00 → $ 2,00']);
  });

  it('keeps an amount on one line with its currency sign', async () => {
    const card = await withConfirmation();
    expect(card.textContent).toContain('$\u00a0412.500,00');
  });

  it('Aprobar calls the confirm endpoint and records who approved', async () => {
    const card = await withConfirmation();
    expect(within(card).getByText('Aprobar DOC-2026-104')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByText(/Aprobado por Lucía/);
    const call = calls.find((c) => c.url === '/api/ai/actions/act-1/confirm');
    expect(call?.method).toBe('POST');
    expect(within(card).queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });

  it('Cancelar calls the reject endpoint and approves nothing', async () => {
    const card = await withConfirmation();
    fireEvent.click(within(card).getByRole('button', { name: 'Cancelar' }));
    await within(card).findByText('Cancelado. No se aprobó nada.');
    expect(calls.some((c) => c.url === '/api/ai/actions/act-1/reject' && c.method === 'POST')).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/confirm'))).toBe(false);
  });

  it.each([
    [404, 'Esta acción ya no está disponible.'],
    [409, 'Esta acción ya se resolvió o venció.'],
  ])('explains a %i and removes the buttons', async (status, message) => {
    actionStatus = status;
    const card = await withConfirmation();
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByText(message);
    expect(within(card).queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });

  it('says what changed when the data of a proposal is no longer the same', async () => {
    const detail = 'Cambió el precio de Taladro desde que armé la propuesta. No creé el pedido: pedímelo de nuevo.';
    actionStatus = 409;
    actionBody = { code: 'AI_ACTION_STALE', detail };
    const card = await withConfirmation();
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByText(detail);
    expect(within(card).queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });

  it('keeps the buttons after any other failure so the person can try again', async () => {
    actionStatus = 500;
    const card = await withConfirmation();
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByRole('alert');
    expect((within(card).getByRole('button', { name: 'Aprobar' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('VantiosChat, a load from an Excel', () => {
  async function proposed(card: Record<string, unknown>) {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('Traé los productos');
    live.push(
      frame(1, 'ACTION_CONFIRM_REQUIRED', {
        pending_action_id: 'act-1',
        tool: 'sellium.import',
        title: 'Traer productos desde un Excel',
        summary: 'texto',
        card,
      }),
    );
    live.push(frame(2, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
    return screen.findByRole('region', { name: 'Confirmar acción' });
  }

  const link = { label: 'Revisar en la pantalla', href: '/sellium/products/import?load=l1&step=review' };
  const clean = {
    subject: 'Productos',
    fields: [
      { name: 'Archivo', value: 'lista.xlsx' },
      { name: 'Nuevos', value: '300' },
      { name: 'Se actualizan', value: '0' },
    ],
    link,
  };

  it('asks the screen behind again once the load is saved, and only then', async () => {
    router.refresh.mockClear();
    actionStatus = 409;
    actionBody = { code: 'IMPORT_BUSY', detail: 'Se están guardando otros datos.' };
    const card = await proposed(clean);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByRole('alert');
    expect(router.refresh).not.toHaveBeenCalled();
    actionStatus = 200;
    actionBody = { status: 'confirmed', resultSummary: 'Carga guardada.' };
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByText(/Aprobado por Lucía/);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('shows the figures and a link to review them, and after confirming, to undo', async () => {
    const card = await proposed(clean);
    expect(within(card).getByText('300')).toBeTruthy();
    expect(within(card).queryByRole('note')).toBeNull();
    const review = within(card).getByRole('link', { name: 'Revisar en la pantalla' });
    expect(review.getAttribute('href')).toBe(link.href);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    await within(card).findByText(/Aprobado por Lucía/);
    const after = within(card).getByRole('link', { name: 'Ver la carga y deshacerla' });
    expect(after.getAttribute('href')).toBe(link.href);
  });

  it('shows the rows left out and the file problems', async () => {
    const card = await proposed({
      ...clean,
      notices: ['Ninguna columna es «Nombre».'],
      fields: [
        ...clean.fields,
        { name: 'Filas que quedan afuera', value: '312' },
        { name: 'Fila 4', value: 'Precio: Escribí un importe.' },
        { name: 'Y además', value: '307 filas más' },
      ],
    });
    expect(within(card).getByRole('note').textContent).toBe('Ninguna columna es «Nombre».');
    expect(within(card).getByText('Precio: Escribí un importe.')).toBeTruthy();
    expect(within(card).getByText('307 filas más')).toBeTruthy();
  });

  it.each([
    [409, 'IMPORT_REVIEW_CHANGED', 'Los datos cambiaron desde que se revisaron. No se guardó nada.'],
    [409, 'IMPORT_IN_PROGRESS', 'Esta carga todavía se está guardando o deshaciendo. Esperá unos segundos.'],
    [500, 'IMPORT_UNCONFIRMED', 'No pudimos confirmar si se guardó. Volvé a abrir la carga antes de reintentar.'],
  ])('says why it did not confirm (%s %s) and keeps the buttons', async (status, code, detail) => {
    actionStatus = status;
    actionBody = { code, detail };
    const card = await proposed(clean);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    expect((await within(card).findByRole('alert')).textContent).toBe(detail);
    expect(within(card).getByRole('button', { name: 'Aprobar' })).toBeTruthy();
  });

  it.each([
    ['AI_ACTION_NOT_GRANTED', 'No tenés permiso para esta acción. Un administrador puede asignarla en Conjuntos de permisos.'],
    ['FORBIDDEN', 'Ya no tenés permiso para crear estos registros. No se guardó nada.'],
  ])('gives the reason of a refusal (403 %s), never that it may have been saved', async (code, detail) => {
    actionStatus = 403;
    actionBody = { code, detail };
    const card = await proposed(clean);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    expect((await within(card).findByRole('alert')).textContent).toBe(detail);
  });

  it('says it does not know when the server timed out', async () => {
    actionStatus = 408;
    actionBody = { code: 'REQUEST_TIMEOUT', detail: 'El servidor no respondió a tiempo.' };
    const card = await proposed(clean);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    expect((await within(card).findByRole('alert')).textContent).toMatch(/^No sabemos si se guardó/);
  });

  it('shows each correction as it was and as it is now', async () => {
    const card = await proposed({
      ...clean,
      fields: [...clean.fields, { name: 'Fila 4 · Precio', before: 'treinta', value: '30' }],
    });
    const term = within(card).getByText('Fila 4 · Precio');
    expect(term.parentElement?.querySelector('dd')?.textContent).toBe('treinta → 30');
  });

  async function twoCards(second: Record<string, unknown>) {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const cards: Array<[string, string, Record<string, unknown>]> = [
      ['act-1', 'Traé los productos', clean],
      ['act-2', 'La fila 4 es 30', { ...clean, ...second }],
    ];
    for (const [id, said, card] of cards) {
      const live = queueStream();
      await ask(said);
      live.push(
        frame(1, 'ACTION_CONFIRM_REQUIRED', {
          pending_action_id: id,
          tool: 'sellium.import',
          title: 'Traer productos desde un Excel',
          summary: 'texto',
          card,
        }),
      );
      live.push(frame(2, 'RUN_FINISHED', { message_id: id, model: 'x', latency_ms: 1 }));
      live.close();
      await waitFor(() =>
        expect(screen.getAllByRole('region', { name: 'Confirmar acción' })).toHaveLength(
          id === 'act-1' ? 1 : 2,
        ),
      );
    }
    return screen.getAllByRole('region', { name: 'Confirmar acción' });
  }

  it('says the earlier card was replaced by the corrected one', async () => {
    const [first, second] = await twoCards({});
    expect(within(first!).queryByRole('button', { name: 'Aprobar' })).toBeNull();
    expect(within(first!).getByRole('status').textContent).toBe(
      'Reemplazada por la tarjeta corregida de más abajo.',
    );
    expect(within(second!).getByRole('button', { name: 'Aprobar' })).toBeTruthy();
  });

  it('leaves the card of another load as it was', async () => {
    const other = { link: { ...link, href: '/sellium/products/import?load=l2&step=review' } };
    const [first] = await twoCards(other);
    expect(within(first!).getByRole('button', { name: 'Aprobar' })).toBeTruthy();
  });

  it('says a new review of the same file and object replaced the card', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    for (const [id, said, load] of [
      ['act-1', 'Traé los productos', 'l1'],
      ['act-2', 'Revisalo de nuevo', 'l2'],
    ] as const) {
      const live = queueStream();
      await ask(said);
      const href = `/sellium/products/import?load=${load}&step=review`;
      live.push(
        frame(1, 'ACTION_CONFIRM_REQUIRED', {
          pending_action_id: id,
          tool: 'sellium.import',
          title: 'Traer productos desde un Excel',
          summary: 'texto',
          card: { ...clean, link: { ...link, href }, group: 'file-1:Product' },
        }),
      );
      live.push(frame(2, 'RUN_FINISHED', { message_id: id, model: 'x', latency_ms: 1 }));
      live.close();
      await waitFor(() =>
        expect(screen.getAllByRole('region', { name: 'Confirmar acción' })).toHaveLength(
          id === 'act-1' ? 1 : 2,
        ),
      );
    }
    const [first] = screen.getAllByRole('region', { name: 'Confirmar acción' });
    expect(within(first!).queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });

  it('never says nothing was saved when the answer is lost', async () => {
    actionStatus = 504;
    const card = await proposed(clean);
    fireEvent.click(within(card).getByRole('button', { name: 'Aprobar' }));
    expect((await within(card).findByRole('alert')).textContent).toBe(
      'No sabemos si se guardó. Tocá «Aprobar» de nuevo: si ya está guardada, no se carga dos veces.',
    );
  });
});

describe('VantiosChat panel views', () => {
  it('stores preferences locally and honours them', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
    const sw = screen.getByRole('switch', { name: 'Enviar con Enter' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}').enterSends).toBe(false);

    fireEvent.keyDown(window, { key: 'Escape' }); // leaves preferences first
    expect(screen.getByRole('complementary', { name: 'VantiOS' })).toBeTruthy();
    queueStream();
    fireEvent.change(textarea(), { target: { value: 'hola' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(runCalls()).toHaveLength(0);
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(runCalls()).toHaveLength(1));
  });

  it('falls back to this session\'s thread when the backend has no thread list', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    const live = queueStream();
    await ask('hola');
    live.push(frame(1, 'RUN_FINISHED', { message_id: 'm', model: 'x', latency_ms: 1 }));
    live.close();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
    await screen.findByText('Esta sesión');
    expect(screen.getByText('Por ahora ves la conversación de esta sesión.')).toBeTruthy();
  });

  it('restores the session thread with its tool trace folded into a summary', async () => {
    window.sessionStorage.setItem('vantios-thread', 't1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/ai/threads/t1'
          ? new Response(
              JSON.stringify({
                id: 't1',
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
                messages: [
                  { id: 'a', role: 'user', content: 'Hola', toolTrace: [], createdAt: '2026-01-01T00:00:00Z' },
                  {
                    id: 'b',
                    role: 'assistant',
                    content: 'Hay 2 docs',
                    createdAt: '2026-01-01T00:00:01Z',
                    toolTrace: [
                      { callId: 'c', tool: 'arconte.list_docs', label: 'Revisando', status: 'ok', durationMs: 1500, summary: '2 filas' },
                    ],
                  },
                ],
              }),
            )
          : new Response('{}', { status: 404 }),
      ),
    );
    render(<VantiosChat username="Lucía" />);
    await screen.findByText('Hay 2 docs', {}, { timeout: 3000 }).catch(() => undefined);
    await openPanel();
    await screen.findByText('Hay 2 docs');
    expect(screen.getByText('Usó 1 herramienta · 1,5 s')).toBeTruthy();
  });
});
