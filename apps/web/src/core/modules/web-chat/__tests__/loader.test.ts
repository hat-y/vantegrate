// @vitest-environment jsdom
// S32: the script a company pastes on its site.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(path.resolve(__dirname, '../../../../../public/chat-web.js'), 'utf8');
const CHAT = 'https://acme.example.com';

function paste(channel: string | null) {
  const script = document.createElement('script');
  Object.defineProperty(script, 'src', { value: `${CHAT}/chat-web.js` });
  if (channel !== null) script.setAttribute('data-canal', channel);
  Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
  new Function(SOURCE)();
  vi.advanceTimersByTime(1000);
}
const frames = () => [...document.querySelectorAll('iframe')];
const say = (data: unknown, origin = CHAT, source: unknown = frames()[0]?.contentWindow) => {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }));
};
const chat = (type: string) => ({ source: 'vantegrate-chat', type });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  frames().forEach((f) => f.remove());
  delete (window as unknown as { __vantegrateChat?: unknown }).__vantegrateChat;
});

describe('chat loader', () => {
  it('adds one hidden frame even when pasted twice, and leaves one global', () => {
    const before = new Set(Object.keys(window));
    paste('web_abc');
    paste('web_abc');
    expect(frames()).toHaveLength(1);
    const [frame] = frames();
    expect(frame.src).toBe(`${CHAT}/chat-web/web_abc#o=${encodeURIComponent(location.origin)}`);
    expect(frame.style.visibility).toBe('hidden');
    expect(frame.title).toBe('Chat');
    expect(Object.keys(window).filter((k) => !before.has(k))).toEqual(['__vantegrateChat']);
    expect(document.cookie).toBe('');
  });

  it('waits for the page to load and the browser to be idle before adding the frame', () => {
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    const idle: (() => void)[] = [];
    vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run));
    paste('web_abc');
    paste('web_abc');
    expect(frames()).toHaveLength(0);
    expect(idle).toHaveLength(0);
    state.mockReturnValue('complete');
    window.dispatchEvent(new Event('load'));
    expect(frames()).toHaveLength(0);
    idle.forEach((run) => run());
    expect(frames()).toHaveLength(1);
  });

  it('does nothing without a well formed channel', () => {
    for (const channel of [null, '', 'a/b', '../login', 'x'.repeat(101)]) paste(channel);
    expect(frames()).toHaveLength(0);
  });

  it('shows the frame only when the chat page itself says ready', () => {
    paste('web_abc');
    const [frame] = frames();
    say(chat('ready'), 'https://evil.example.com');
    say(chat('ready'), CHAT, window);
    say({ source: 'other', type: 'ready' });
    say('ready');
    say(chat('open'));
    expect(frame.style.visibility).toBe('hidden');
    say(chat('ready'));
    expect(frame.style.visibility).toBe('visible');
    expect(frame.style.width).toBe('60px');
    expect(frame.style.getPropertyPriority('width')).toBe('important');
  });

  it('loads the frame again, twice at most, while the chat page never says ready', () => {
    paste('web_abc');
    const seen = [frames()[0].contentWindow];
    for (const wait of [15_000, 60_000, 600_000]) {
      vi.advanceTimersByTime(wait);
      expect(frames()).toHaveLength(1);
      seen.push(frames()[0].contentWindow);
    }
    expect(new Set(seen).size).toBe(3);
    say(chat('ready'));
    expect(frames()[0].style.visibility).toBe('visible');
  });

  it('leaves a ready frame alone', () => {
    paste('web_abc');
    say(chat('ready'));
    const first = frames()[0].contentWindow;
    vi.advanceTimersByTime(600_000);
    expect(frames()[0].contentWindow).toBe(first);
  });

  it('brings no colour of its own', () => {
    expect(SOURCE).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });

  it('grows when the chat opens and goes back to the bubble when it closes', () => {
    paste('web_abc');
    const [frame] = frames();
    say(chat('ready'));
    say(chat('open'));
    expect(frame.style.width).not.toBe('60px');
    say(chat('closed'));
    expect(frame.style.width).toBe('60px');
    expect(frame.style.height).toBe('60px');
  });
});
