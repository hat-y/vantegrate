// @vitest-environment jsdom
// S32: the chat a visitor uses inside the frame.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../ChatWidget';

const posted: unknown[] = [];
const sends: { idempotency: string | null; body: Record<string, string>; credentials?: string }[] = [];
let replies: (() => Response)[] = [];
let history: unknown[] = [];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const accepted = () => json(202, { messageId: 'm1', conversationId: 'c', status: 'queued', humanInTheLoop: false });

beforeEach(() => {
  posted.length = 0;
  sends.length = 0;
  replies = [];
  history = [];
  window.location.hash = `#o=${encodeURIComponent('https://tienda.com')}`;
  vi.spyOn(window, 'parent', 'get').mockReturnValue({
    postMessage: (data: unknown, origin: string) => posted.push([data, origin]),
  } as unknown as Window);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return json(200, { messages: history, nextCursor: null, latestCursor: null });
    const headers = new Headers(init.headers);
    sends.push({ idempotency: headers.get('idempotency-key'), body: JSON.parse(String(init.body)), credentials: init.credentials });
    return (replies.shift() ?? accepted)();
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.location.hash = '';
});

const widget = () => render(
  <ChatWidget channelKey="web_a" company="Acme" logoUrl={null} accentColor={null} sites={['tienda.com']} />,
);
const openChat = async () => fireEvent.click(await screen.findByRole('button', { name: /Abrir el chat/ }));
const giveName = (name = 'Ana') => {
  fireEvent.change(screen.getByLabelText('Tu nombre'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
};
const write = (text: string) => {
  const box = screen.getByLabelText('Tu mensaje');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
};
const toPage = (type: string) => [{ source: 'vantegrate-chat', type }, 'https://tienda.com'];

describe('chat widget', () => {
  it('tells an authorized page it is ready, and only that page', async () => {
    widget();
    await waitFor(() => expect(posted).toEqual([toPage('ready')]));
  });

  it('shows nothing and says nothing to a page that is not on the list', async () => {
    window.location.hash = `#o=${encodeURIComponent('https://otra.com')}`;
    const view = widget();
    await new Promise((r) => setTimeout(r, 20));
    expect(view.container.innerHTML).toBe('');
    expect(posted).toEqual([]);
  });

  it('asks only the name once, then sends with the channel and no cookies', async () => {
    widget();
    await openChat();
    expect(screen.queryByLabelText('Tu mensaje')).toBeNull();
    giveName('  Ana  ');
    write('hola');
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0].body).toMatchObject({ channelKey: 'web_a', channel: 'Web', chatInput: 'hola', displayName: 'Ana' });
    expect(sends[0].body.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sends[0].credentials).toBe('omit');
    expect(screen.getByText('hola')).toBeTruthy();
    cleanup();
    widget();
    await openChat();
    expect(screen.queryByLabelText('Tu nombre')).toBeNull();
  });

  it('stops saying a person will answer once a person did', async () => {
    widget();
    await openChat();
    giveName();
    replies = [() => json(202, { messageId: 'm1', conversationId: 'c', status: 'queued', humanInTheLoop: true })];
    write('hola');
    await screen.findByText(/Te va a responder una persona/);
    history = [{ id: 'h1', author: 'human', content: 'Buenas', createdAt: new Date().toISOString() }];
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('Buenas');
    expect(screen.queryByText(/Te va a responder una persona/)).toBeNull();
  });

  it.each([
    ['a\u{61c}b'],
    ['a\u{2028}b'],
    ['\u{200b}'],
    ['\u{3164}'],
    ['a\u{e0041}'],
  ])('does not take %j as a name and says why', async (name) => {
    widget();
    await openChat();
    giveName(name);
    expect(screen.getByRole('alert').textContent).toBe('Escribí tu nombre con letras que se vean, sin caracteres ocultos.');
    expect(screen.queryByLabelText('Tu mensaje')).toBeNull();
  });

  it.each([['José Núñez'], ["D’Angelo O'Brien"], ['👩\u{200d}💻 Zoë']])('takes the real name %j', async (name) => {
    widget();
    await openChat();
    giveName(name);
    expect(screen.getByLabelText('Tu mensaje')).toBeTruthy();
  });

  it('keeps a failed message and retries it with the same Idempotency-Key', async () => {
    replies = [() => json(502, {}), accepted];
    widget();
    await openChat();
    giveName();
    write('hola');
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(sends).toHaveLength(2));
    expect(sends[0].idempotency).toBeTruthy();
    expect(sends[1].idempotency).toBe(sends[0].idempotency);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull());
    expect(screen.getAllByText('hola')).toHaveLength(1);
  });

  it('breaks the line with Shift+Enter and sends nothing empty', async () => {
    widget();
    await openChat();
    giveName();
    const box = screen.getByLabelText('Tu mensaje');
    fireEvent.change(box, { target: { value: 'a' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sends).toHaveLength(0);
  });

  it.each([
    [429, 'RATE_LIMITED', /muchos mensajes/],
    [409, 'CONTACT_BLOCKED', /No podemos recibir tus mensajes/],
    [404, 'CHAT_NOT_AVAILABLE', /no está disponible/],
    [409, 'CHAT_SESSION_UNAVAILABLE', /no puede seguir/],
  ])('says %s %s in plain words', async (status, code, words) => {
    replies = [() => json(status, { code })];
    widget();
    await openChat();
    giveName();
    write('hola');
    expect((await screen.findAllByText(words)).length).toBeGreaterThan(0);
  });

  it('closes with Escape and tells the page', async () => {
    widget();
    await openChat();
    await waitFor(() => expect(posted.at(-1)).toEqual(toPage('open')));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(posted.at(-1)).toEqual(toPage('closed')));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks the bubble when an answer is unread', async () => {
    window.localStorage.setItem('vg-chat:web_a', JSON.stringify({ sessionId: 's', name: 'Ana', seenId: 'a' }));
    history = [
      { id: 'a', author: 'client', content: 'hola', createdAt: new Date().toISOString() },
      { id: 'b', author: 'human', content: 'buenas', createdAt: new Date().toISOString() },
    ];
    widget();
    expect(await screen.findByRole('button', { name: /mensaje nuevo/ })).toBeTruthy();
    await openChat();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /mensaje nuevo/ })).toBeNull();
  });
});

const stored = () => JSON.parse(window.localStorage.getItem('vg-chat:web_a') ?? 'null') as { sessionId: string; name: string } | null;
const otherTab = () => act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'vg-chat:web_a' })));
const poll = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));
const message = (id: string, content: string) => ({ id, author: 'client', content, createdAt: new Date().toISOString() });
const tab = () => {
  const { container } = widget();
  const q = within(container);
  return {
    q,
    open: () => fireEvent.click(q.getByRole('button', { name: /Abrir el chat/ })),
    name: (value: string) => {
      fireEvent.change(q.getByLabelText('Tu nombre'), { target: { value } });
      fireEvent.click(q.getByRole('button', { name: 'Empezar' }));
    },
    write: (text: string) => {
      fireEvent.change(q.getByLabelText('Tu mensaje'), { target: { value: text } });
      fireEvent.keyDown(q.getByLabelText('Tu mensaje'), { key: 'Enter' });
    },
  };
};

describe('two tabs', () => {
  it('opened before the name was given, joins the same conversation without asking', async () => {
    const a = tab();
    const b = tab();
    a.open();
    a.name('Ana');
    a.write('hola');
    await waitFor(() => expect(sends).toHaveLength(1));
    const { sessionId } = stored()!;
    b.open();
    expect(b.q.queryByLabelText('Tu nombre')).toBeNull();
    expect(stored()).toMatchObject({ sessionId, name: 'Ana' });
  });

  it('never overwrites the session when both had already asked for the name', async () => {
    const a = tab();
    const b = tab();
    a.open();
    b.open();
    a.name('Ana');
    const { sessionId } = stored()!;
    b.name('Beto');
    expect(stored()).toMatchObject({ sessionId, name: 'Ana' });
    b.write('hola');
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0].body).toMatchObject({ sessionId, displayName: 'Ana' });
  });

  it('follows what the other tab stores, and sends with the session that stayed', async () => {
    const a = tab();
    a.open();
    window.localStorage.setItem('vg-chat:web_a', JSON.stringify({ sessionId: 'first', name: 'Ana', seenId: null }));
    otherTab();
    expect(a.q.queryByLabelText('Tu nombre')).toBeNull();
    // Both wrote at once: the last one stored wins, here before its event arrives.
    window.localStorage.setItem('vg-chat:web_a', JSON.stringify({ sessionId: 'last', name: 'Bo', seenId: null }));
    a.write('hola');
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0].body).toMatchObject({ sessionId: 'last', displayName: 'Bo' });
    window.localStorage.removeItem('vg-chat:web_a');
    otherTab();
    expect(a.q.getByLabelText('Tu nombre')).toBeTruthy();
    expect(a.q.queryByText('hola')).toBeNull();
  });
});

describe('a shared computer', () => {
  it('forgets the name and the session of this browser and starts over', async () => {
    widget();
    await openChat();
    giveName();
    write('hola');
    await waitFor(() => expect(sends).toHaveLength(1));
    const before = stored()!.sessionId;
    fireEvent.click(screen.getByRole('button', { name: 'No soy Ana' }));
    expect(stored()).toBeNull();
    expect((screen.getByLabelText('Tu nombre') as HTMLInputElement).value).toBe('');
    giveName('Bo');
    expect(screen.queryByText('hola')).toBeNull();
    expect(stored()!.sessionId).not.toBe(before);
  });
});

describe('a lost answer and the limits', () => {
  const lost = () => {
    throw new TypeError('lost');
  };

  it('shows the message once and settles it with the same Idempotency-Key', async () => {
    replies = [lost, accepted];
    widget();
    await openChat();
    giveName();
    write('hola');
    await screen.findByRole('button', { name: 'Reintentar' });
    history = [message('m1', 'hola')];
    await poll();
    await waitFor(() => expect(sends).toHaveLength(2));
    expect(sends[1].idempotency).toBe(sends[0].idempotency);
    expect(screen.getAllByText('hola')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('shows it once while the answer is still on its way', async () => {
    widget();
    await openChat();
    giveName();
    await poll();
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(() => {}));
    write('hola');
    history = [message('m1', 'hola')];
    await poll();
    await waitFor(() => expect(screen.queryByText('Enviando…')).toBeNull());
    expect(screen.getAllByText('hola')).toHaveLength(1);
  });

  it('does not take an earlier message with the same words for the failed one', async () => {
    window.localStorage.setItem('vg-chat:web_a', JSON.stringify({ sessionId: 's', name: 'Ana', seenId: null }));
    history = [message('old', 'hola')];
    replies = [lost];
    widget();
    await openChat();
    await screen.findByText('hola');
    write('hola');
    await screen.findByRole('button', { name: 'Reintentar' });
    await poll();
    expect(screen.getAllByText('hola')).toHaveLength(2);
    expect(sends).toHaveLength(1);
  });

  it('never hides a message that could not be confirmed, even next to an older one with the same words', async () => {
    window.localStorage.setItem('vg-chat:web_a', JSON.stringify({ sessionId: 's', name: 'Ana', seenId: null }));
    vi.mocked(fetch).mockImplementationOnce(async () => json(503, {}));
    replies = [lost, lost, accepted];
    widget();
    await openChat();
    write('hola');
    await screen.findByRole('button', { name: 'Reintentar' });
    history = [message('old', 'hola')];
    await poll();
    await waitFor(() => expect(sends).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByText('hola')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(sends).toHaveLength(3));
    expect(new Set(sends.map((x) => x.idempotency)).size).toBe(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull());
    expect(screen.getAllByText('hola')).toHaveLength(2);
  });

  it.each([
    ['2400', 'No podemos recibir tu mensaje por ahora. Probá de nuevo en un rato, en unos 40 minutos.'],
    ['61', 'No podemos recibir tu mensaje por ahora. Probá de nuevo en un rato, en unos 2 minutos.'],
    ['60', 'Mandaste muchos mensajes seguidos. Esperá un momento y reintentá.'],
  ])('says when to try again after Retry-After %s', async (seconds, words) => {
    replies = [() => new Response('{}', { status: 429, headers: { 'Retry-After': seconds } })];
    widget();
    await openChat();
    giveName();
    write('hola');
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('keeps the list of messages a list inside the live log', async () => {
    widget();
    await openChat();
    giveName();
    const log = screen.getByRole('log', { name: 'Mensajes' });
    expect(within(log).getByRole('list')).toBeTruthy();
  });
});
