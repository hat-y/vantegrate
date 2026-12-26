// @vitest-environment jsdom
/** The console in the navy of the system, and its views with a hover that is seen (sellium-excel T6). */

import React from 'react';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatViewBar } = await import('../ChatViewBar');

const CHAT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === '__tests__' ? [] : e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
const offenders = (bad: (source: string) => boolean) =>
  files(CHAT)
    .filter((path) => bad(readFileSync(path, 'utf8')))
    .map((path) => path.slice(CHAT.length + 1));

const VIEWS = [
  { key: 'all' as const, label: 'Todas', count: 5 },
  { key: 'mine' as const, label: 'Mías', count: 0 },
];

function show() {
  return render(
    <ChatConsoleLayout userKey="u1" sidebar={<ChatViewBar views={VIEWS} current="all" onSelect={() => {}} />}>
      <div>hilo</div>
    </ChatConsoleLayout>,
  );
}
const view = (name: string) => screen.getByRole('button', { name });
const fold = () => fireEvent.click(screen.getByRole('button', { name: 'Plegar barra de vistas' }));

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
});
afterEach(cleanup);

describe('the console is navy', () => {
  it('remints no palette', () => {
    show();
    expect(screen.getByTestId('chat-console-frame').hasAttribute('data-accent')).toBe(false);
    expect(offenders((s) => /data-accent=/.test(s))).toEqual([]);
  });

  it('writes no green of its own', () => {
    expect(offenders((s) => /#(12b886|0e8a66|0a6b4f|d1fae5)|18,\s*184,\s*134|18 184 134|209 250 229/i.test(s))).toEqual([]);
  });

  it('puts no dark text on the solid navy', () => {
    const solid = /(?<![\w-:])bg-primary(?![\w/-])/;
    expect(
      offenders((s) =>
        (s.match(/(['"`])(?:(?!\1)[^\n])*\1/g) ?? []).some((c) => solid.test(c) && /(?<![\w-:])text-text-main/.test(c)),
      ),
    ).toEqual([]);
  });
});

describe('the views of the console', () => {
  it('a soft tint under the pointer, a soft box when chosen, no bracket', () => {
    show();
    const chosen = view('Todas, 5').className;
    const other = view('Mías, 0').className;
    // A tint that reads blue (the navy at low opacity reads grey), made from the tokens.
    expect(other).toContain('hover:bg-hover-tint');
    const css = readFileSync(join(CHAT, '../../design-system/sellium.css'), 'utf8');
    expect(css).toMatch(/--color-hover-tint: color-mix\(in srgb, var\(--color-status-info\) \d+%, var\(--color-surface\)\);/);
    expect(other).toContain('hover:text-primary');
    expect(other).toContain('duration-150');
    expect(other).toContain('motion-reduce:transition-none');
    expect(chosen).toContain('bg-primary-soft');
    expect(chosen).toContain('font-bold');
    // Told apart from the pointer's tint at a glance: it has an edge.
    expect(chosen).toContain('ring-1 ring-inset ring-primary/35');
    expect(other).not.toContain('ring-inset');
    // Hovering the chosen one changes nothing.
    expect(chosen).not.toMatch(/hover:/);
    expect(chosen).not.toContain('shadow-inset-primary');
    expect(offenders((s) => s.includes('shadow-inset-primary'))).toEqual([]);
  });

  it('folded: the name at once beside it, by pointer or keyboard, outside the bar, with no native one', () => {
    show();
    expect(view('Mías, 0').getAttribute('title')).toBe('Mías');
    fold();
    const mine = view('Mías, 0');
    expect(mine.getAttribute('title')).toBeNull();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(mine);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toBe('Mías');
    // In the body, fixed: neither the scroll of the bar nor the list covers or cuts it.
    expect(tip.parentElement).toBe(document.body);
    expect(tip.className).toContain('fixed');
    fireEvent.mouseLeave(mine);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(mine);
    expect(screen.getByRole('tooltip').textContent).toBe('Mías');
    fireEvent.keyDown(mine, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(mine);
    fireEvent.blur(mine);
    expect(screen.queryByRole('tooltip')).toBeNull();
    // The number sits on the axis of its icon.
    const count = mine.querySelector('span[aria-hidden="true"]')!.className;
    expect(count).toContain('text-center');
    expect(count).not.toMatch(/text-right|min-w-6/);
  });
});
