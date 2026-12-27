// @vitest-environment jsdom
// S32: the script a company pastes on its site.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SOURCE = readFileSync(path.resolve(__dirname, '../../../../../public/chat-web.js'), 'utf8');
const CHAT = 'https://acme.example.com';

function paste(channel: string | null) {
  const script = document.createElement('script');
  Object.defineProperty(script, 'src', { value: `${CHAT}/chat-web.js` });
  if (channel !== null) script.setAttribute('data-canal', channel);
  Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
  new Function(SOURCE)();
}
const frames = () => [...document.querySelectorAll('iframe')];
const say = (data: unknown, origin = CHAT, source: unknown = frames()[0]?.contentWindow) => {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }));
};
const chat = (type: string) => ({ source: 'vantegrate-chat', type });

afterEach(() => {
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
