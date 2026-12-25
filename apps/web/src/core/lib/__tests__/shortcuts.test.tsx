// @vitest-environment jsdom
// The signs of the shortcuts say the keys of the device in use (sellium-records S29).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import EntityDetailHotkeys from '@/core/components/entity/EntityDetailHotkeys';
import EntityListHotkeys from '@/core/components/entity/EntityListHotkeys';
import { PrefsView } from '@/core/modules/vantios/Views';
import { useKeyboard, withMod } from '../shortcuts';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile';

function device(platform: string, userAgent: string, touch = false) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: touch && query.includes('pointer: coarse'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function Signs() {
  const keyboard = useKeyboard();
  return <p>{[withMod(keyboard, 'K'), withMod(keyboard, 'Enter')].join('|')}</p>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the keys a sign shows', () => {
  it.each([
    ['a Mac', 'MacIntel', MAC, false, '⌘K|⌘ Enter'],
    ['Windows', 'Win32', WINDOWS, false, 'Ctrl+K|Ctrl+Enter'],
    ['Linux', 'Linux x86_64', LINUX, false, 'Ctrl+K|Ctrl+Enter'],
    ['a phone', 'Linux armv8l', ANDROID, true, '|'],
  ])('are those of %s', (_name, platform, userAgent, touch, text) => {
    device(platform, userAgent, touch);
    const { container } = render(<Signs />);
    expect(container.textContent).toBe(text);
  });

  it('are not written before the page knows its device', () => {
    device('Win32', WINDOWS);
    expect(renderToString(<Signs />)).toBe('<p>|</p>');
  });

  it('in the preferences of VantiOS are left out on a phone', () => {
    const prefs = { showSteps: true, openWithContext: true, enterSends: true, voiceLanguage: 'auto' as const };
    device('Win32', WINDOWS);
    render(<PrefsView active={false} busy={false} prefs={prefs} onChange={() => {}} onHistoryDeleted={() => {}} />);
    expect(screen.getByText('Ctrl+J')).toBeTruthy();
    expect(screen.getByText(/\(Ctrl\+K\)/)).toBeTruthy();
    cleanup();
    device('Linux armv8l', ANDROID, true);
    render(<PrefsView active={false} busy={false} prefs={prefs} onChange={() => {}} onHistoryDeleted={() => {}} />);
    expect(screen.queryByText('Atajo para abrir')).toBeNull();
    expect(screen.queryByText(/Shift/)).toBeNull();
  });
});

describe('E and N', () => {
  const press = (key: string, more: object = {}) => fireEvent.keyDown(document.body, { key, ...more });

  it.each([
    ['e', 'entity-detail-edit', EntityDetailHotkeys],
    ['n', 'create-entity-button', EntityListHotkeys],
  ])('%s works with Shift or without it, and leaves the keys of the browser alone', (key, testId, Hotkeys) => {
    const click = vi.fn();
    render(
      <>
        <Hotkeys />
        <button type="button" data-testid={testId} onClick={click} />
        <input aria-label="campo" />
      </>,
    );
    press(key);
    press(key.toUpperCase(), { shiftKey: true });
    expect(click).toHaveBeenCalledTimes(2);
    press(key, { metaKey: true });
    press(key, { ctrlKey: true });
    press(key, { ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(screen.getByLabelText('campo'), { key });
    expect(click).toHaveBeenCalledTimes(2);
  });
});
