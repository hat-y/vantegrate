// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkParts } from '../links';
import { isAllowedParent } from '../parent';
import { nextPollDelay } from '../polling';
import { openVisitorStore } from '../storage';

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('visitor session', () => {
  it('is kept by channel across loads', () => {
    const first = openVisitorStore('web_a');
    expect(first.read()).toBeNull();
    first.write({ sessionId: 's1', name: 'Ana', seenId: null });
    expect(openVisitorStore('web_a').read()).toEqual({ sessionId: 's1', name: 'Ana', seenId: null });
    expect(openVisitorStore('web_b').read()).toBeNull();
  });

  it('lives in memory when storage is blocked or holds rubbish', () => {
    window.localStorage.setItem('vg-chat:web_a', '{nope');
    expect(openVisitorStore('web_a').read()).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const store = openVisitorStore('web_a');
    store.write({ sessionId: 's2', name: 'Bo', seenId: 'm' });
    expect(store.read()).toEqual({ sessionId: 's2', name: 'Bo', seenId: 'm' });
  });
});

describe('links in a message', () => {
  it('links web addresses only and leaves the punctuation out', () => {
    expect(linkParts('mirá https://a.com/x?q=1. y (http://b.com)')).toEqual([
      { text: 'mirá ' },
      { text: 'https://a.com/x?q=1', href: 'https://a.com/x?q=1' },
      { text: '. y (' },
      { text: 'http://b.com', href: 'http://b.com' },
      { text: ')' },
    ]);
    for (const plain of ['javascript:alert(1)', 'data:text/html,x', '<img src=x>', 'https://user:pw@evil.com']) {
      expect(linkParts(plain)).toEqual([{ text: plain }]);
    }
  });
});

describe('the page that frames the chat', () => {
  it('must be one of the sites, over https', () => {
    const sites = ['tienda.com'];
    expect(isAllowedParent('https://tienda.com', sites, false)).toBe(true);
    for (const bad of ['http://tienda.com', 'https://tienda.com:8443', 'https://www.tienda.com',
      'https://tienda.com.evil.com', 'null', '', 'https://tienda.com/x']) {
      expect(isAllowedParent(bad, sites, false), bad).toBe(false);
    }
    expect(isAllowedParent('http://tienda.com:4500', sites, true)).toBe(true);
  });
});

describe('polling', () => {
  const open = { open: true, hidden: false, idle: 0, sinceActivityMs: 0 };
  it('slows down when idle or hidden', () => {
    expect(nextPollDelay(open)).toBe(3000);
    expect(nextPollDelay({ ...open, idle: 3 })).toBeGreaterThan(3000);
    expect(nextPollDelay({ ...open, idle: 100 })).toBe(15000);
    expect(nextPollDelay({ ...open, hidden: true })).toBe(30000);
  });
  it('stops once the panel is closed and nothing has happened for a while', () => {
    expect(nextPollDelay({ ...open, open: false })).toBe(20000);
    expect(nextPollDelay({ ...open, open: false, sinceActivityMs: 11 * 60_000 })).toBeNull();
    expect(nextPollDelay({ ...open, open: false, sinceActivityMs: null })).toBeNull();
  });
});
