// @vitest-environment jsdom

import React from 'react';
import Link from 'next/link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  clearPrefs,
  installLayoutStubs,
  setFrameWidth,
  setViewport,
} from './consoleTestHarness';

let pathname = '/sellium/chat-console';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatViewBar } = await import('../ChatViewBar');

const VIEWS = [
  { key: 'all' as const, label: 'Todas', count: 3 },
  { key: 'needs' as const, label: 'Necesitan persona', count: 1 },
];

function Bar() {
  return <ChatViewBar views={VIEWS} current="all" onSelect={() => {}} />;
}

function frame(userKey = 'u1', children: React.ReactNode = <div>hilo</div>) {
  return (
    <ChatConsoleLayout userKey={userKey} sidebar={<Bar />}>
      {children}
    </ChatConsoleLayout>
  );
}

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  pathname = '/sellium/chat-console';
});
afterEach(cleanup);

describe('height of the console', () => {
  function bar(top: number, height: number) {
    const nav = document.createElement('nav');
    nav.dataset.testid = 'mobile-bottom-nav';
    nav.getBoundingClientRect = () => new DOMRect(0, top, 390, height);
    document.body.append(nav);
    return nav;
  }

  it.each([
    ['ends where the bar of the phone starts', 779, 65, 779],
    ['takes the whole height where that bar is hidden', 0, 0, 844],
  ])('%s', (_name, top, height, bottom) => {
    setViewport(390);
    vi.stubGlobal('innerHeight', 844);
    const nav = bar(top, height);
    render(frame());
    const el = screen.getByTestId('chat-console-frame');
    expect(el.style.height).toBe(`${bottom - el.getBoundingClientRect().top}px`);
    nav.remove();
    vi.unstubAllGlobals();
  });
});

describe('list/thread divider', () => {
  it('moves with the arrows, Home and End, and the width survives a remount', () => {
    setViewport(1600);
    setFrameWidth(1600);
    const first = render(frame());
    const divider = screen.getByRole('separator', { name: /ancho de la lista/i });
    expect(divider.getAttribute('aria-valuenow')).toBe('360');
    expect(divider.getAttribute('aria-valuemin')).toBe('300');
    // 1600 frame - 216 view bar - 12 divider - 448 minimum thread
    expect(divider.getAttribute('aria-valuemax')).toBe('924');

    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('376');
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(divider.getAttribute('aria-valuenow')).toBe('344');
    fireEvent.keyDown(divider, { key: 'Home' });
    expect(divider.getAttribute('aria-valuenow')).toBe('300');
    fireEvent.keyDown(divider, { key: 'End' });
    expect(divider.getAttribute('aria-valuenow')).toBe('924');
    expect(window.localStorage.getItem('vantegrate.chat.console.u1.listWidth')).toBe('924');

    first.unmount();
    render(frame());
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('924');
  });

  it('moves the list with the pointer, and saves only when it is released', () => {
    setViewport(1600);
    setFrameWidth(1600);
    render(frame());
    const divider = screen.getByRole('separator');
    const live = () => screen.getByTestId('chat-console-frame').style.getPropertyValue('--chat-list-width');
    const saved = () => window.localStorage.getItem('vantegrate.chat.console.u1.listWidth');

    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 650 });
    expect(live()).toBe('410px');
    expect(divider.getAttribute('aria-valuenow')).toBe('410');
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 100 });
    expect(live()).toBe('300px');
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 700 });
    expect(live()).toBe('460px');
    expect(saved()).toBeNull();
    fireEvent.pointerUp(divider, { pointerId: 1 });
    expect(live()).toBe('460px');
    expect(saved()).toBe('460');
  });

  it('does not let the browser start dragging the chat beside it', () => {
    setViewport(1600);
    setFrameWidth(1600);
    render(frame());
    const divider = screen.getByRole('separator');
    expect(fireEvent.mouseDown(divider)).toBe(false);
    expect(document.activeElement).toBe(divider);
  });

  it('Escape puts the list back where it was', () => {
    setViewport(1600);
    setFrameWidth(1600);
    render(frame());
    const divider = screen.getByRole('separator');
    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 700 });
    fireEvent.keyDown(divider, { key: 'Escape' });
    fireEvent.pointerUp(divider, { pointerId: 1 });
    expect(divider.getAttribute('aria-valuenow')).toBe('360');
    expect(screen.getByTestId('chat-console-frame').style.getPropertyValue('--chat-list-width')).toBe('360px');
    expect(window.localStorage.getItem('vantegrate.chat.console.u1.listWidth')).toBeNull();
  });

  it('keeps each user preference apart and restores the default on double click', () => {
    setViewport(1600);
    setFrameWidth(1600);
    window.localStorage.setItem('vantegrate.chat.console.u1.listWidth', '500');
    const { unmount } = render(frame('u1'));
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('500');
    fireEvent.doubleClick(screen.getByRole('separator'));
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('360');
    unmount();
    render(frame('u2'));
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('360');
  });

  it('is absent on tablet, where the list has a fixed width', () => {
    setViewport(1024);
    setFrameWidth(1024);
    render(frame());
    expect(screen.queryByRole('separator')).toBeNull();
  });
});

describe('view bar fold', () => {
  it('starts as a rail on laptop and the unfolded choice persists', () => {
    setViewport(1366);
    setFrameWidth(1366);
    const first = render(frame());
    expect(screen.getByRole('navigation', { name: /vistas/i }).getAttribute('data-rail')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar barra de vistas' }));
    expect(screen.getByRole('navigation', { name: /vistas/i }).getAttribute('data-rail')).toBe('false');
    expect(window.localStorage.getItem('vantegrate.chat.console.u1.viewBarFolded')).toBe('false');
    first.unmount();
    render(frame());
    expect(screen.getByRole('navigation', { name: /vistas/i }).getAttribute('data-rail')).toBe('false');
  });

  it('is open by default on desktop and the folded choice persists', () => {
    setViewport(1600);
    setFrameWidth(1600);
    const first = render(frame());
    expect(screen.getByRole('navigation', { name: /vistas/i }).getAttribute('data-rail')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Plegar barra de vistas' }));
    expect(window.localStorage.getItem('vantegrate.chat.console.u1.viewBarFolded')).toBe('true');
    first.unmount();
    render(frame());
    expect(screen.getByRole('button', { name: 'Mostrar barra de vistas' })).toBeTruthy();
  });

  it('folds to a visible rail when desktop frame narrows under VantiOS docking, and can be expanded', () => {
    setViewport(1440);
    setFrameWidth(1024);
    render(frame());
    const nav = screen.getByRole('navigation', { name: /vistas/i });
    expect(nav.getAttribute('data-rail')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar barra de vistas' }));
    expect(nav.getAttribute('data-rail')).toBe('false');
  });
});

describe('phone single pane', () => {
  function Inbox() {
    return (
      <div data-testid="scroller" style={{ overflow: 'auto' }}>
        <Link href="/sellium/chat-console/c1" aria-current="true">
          Ana
        </Link>
      </div>
    );
  }
  const phoneFrame = () => (
    <ChatConsoleLayout userKey="u1" sidebar={<Inbox />}>
      <div>hilo</div>
    </ChatConsoleLayout>
  );

  it('shows the list, then the thread, then the list again without losing scroll or selection', () => {
    setViewport(390);
    setFrameWidth(390);
    const { rerender } = render(phoneFrame());
    const list = screen.getByTestId('chat-list-pane');
    const thread = screen.getByTestId('chat-thread-pane');
    const scroller = screen.getByTestId('scroller');
    scroller.scrollTop = 120;
    expect(list.hasAttribute('inert')).toBe(false);
    expect(thread.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('separator')).toBeNull();

    pathname = '/sellium/chat-console/c1';
    rerender(phoneFrame());
    expect(list.hasAttribute('inert')).toBe(true);
    expect(thread.hasAttribute('inert')).toBe(false);

    pathname = '/sellium/chat-console';
    rerender(phoneFrame());
    expect(list.hasAttribute('inert')).toBe(false);
    expect(thread.hasAttribute('inert')).toBe(true);
    // Same DOM node (never unmounted): scroll position and selection are intact.
    expect(screen.getByTestId('scroller')).toBe(scroller);
    expect(scroller.scrollTop).toBe(120);
    expect(screen.getByRole('link', { name: 'Ana' }).getAttribute('aria-current')).toBe('true');
  });

  it('shows both panes side by side on a laptop', () => {
    setViewport(1366);
    setFrameWidth(1366);
    render(phoneFrame());
    expect(screen.getByTestId('chat-list-pane').hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('chat-thread-pane').hasAttribute('inert')).toBe(false);
  });
});
