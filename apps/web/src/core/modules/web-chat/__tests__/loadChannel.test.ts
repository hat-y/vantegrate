// @vitest-environment node
// S32: the web server reads the channel quietly, briefly and without mixing companies.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({ backendFetch: api }));

const channel = (name: string) => ({ brand: { name }, sites: ['tienda.com'], open: true, accentColor: null });
const ok = (name = 'Acme') => () => new Response(JSON.stringify(channel(name)), { status: 200 });
const status = (code: number) => () => new Response('{}', { status: code });
const down = () => () => {
  throw new TypeError('down');
};
let answers: (() => Response)[] = [];

async function loader() {
  const { loadChatChannel } = await import('../loadChannel');
  return async (host = 'acme.example.com', key = 'web_a') => {
    const result = loadChatChannel(new Headers({ host }), key);
    await vi.advanceTimersByTimeAsync(1_100);
    return result;
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  answers = [];
  api.mockReset();
  api.mockImplementation(async () => (answers.shift() ?? ok())());
});
afterEach(() => vi.useRealTimers());

describe('reading the channel', () => {
  it.each([['429', status(429)], ['502', status(502)], ['a lost connection', down()]])(
    'retries %s briefly, and does not remember the failure',
    async (_, failing) => {
      const load = await loader();
      answers = [failing, failing];
      expect(await load()).toEqual(channel('Acme'));
      expect(api).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(120_000);
      answers = [failing, failing, failing];
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await load()).toBeNull();
      expect(warned.mock.calls).toEqual([['[web-chat] channel not read: its chat stays hidden']]);
      expect(await load()).toEqual(channel('Acme'));
      expect(warned).toHaveBeenCalledTimes(1);
      warned.mockRestore();
    },
  );

  it('asks once for an unknown channel', async () => {
    const load = await loader();
    answers = [status(404)];
    expect(await load()).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('keeps an answer a few seconds, apart for each company and channel', async () => {
    const load = await loader();
    answers = [ok('Acme'), ok('Globex'), ok('Acme 2')];
    expect(await load('acme.example.com')).toEqual(channel('Acme'));
    expect(await load('globex.example.com')).toEqual(channel('Globex'));
    expect(await load('acme.example.com', 'web_b')).toEqual(channel('Acme 2'));
    expect(await load('globex.example.com')).toEqual(channel('Globex'));
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('stops serving a removed channel after ten seconds, or one minute while the API cannot be read', async () => {
    const load = await loader();
    await load();
    vi.advanceTimersByTime(20_000);
    answers = [status(429)];
    expect(await load()).toEqual(channel('Acme'));
    vi.advanceTimersByTime(40_000);
    answers = [status(429), status(429), status(429)];
    expect(await load()).toBeNull();
    await load();
    vi.advanceTimersByTime(11_000);
    answers = [status(404)];
    expect(await load()).toBeNull();
    answers = [down(), down(), down()];
    expect(await load()).toBeNull();
  });

  it('holds a bounded number of channels', async () => {
    const load = await loader();
    for (let i = 0; i <= 500; i++) {
      const { loadChatChannel } = await import('../loadChannel');
      await loadChatChannel(new Headers({ host: 'acme.example.com' }), `web_${i}`);
    }
    api.mockClear();
    await load('acme.example.com', 'web_500');
    expect(api).not.toHaveBeenCalled();
    await load('acme.example.com', 'web_0');
    expect(api).toHaveBeenCalledTimes(1);
  });
});
