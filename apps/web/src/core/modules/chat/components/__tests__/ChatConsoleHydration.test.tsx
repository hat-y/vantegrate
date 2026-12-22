// @vitest-environment jsdom
// The console hydrates the server markup even with a stored preference, also in the part that
// hydrates late (its Suspense boundary).
import React, { Suspense } from 'react';
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPrefs, installLayoutStubs, setViewport } from './consoleTestHarness';

vi.mock('next/navigation', () => ({ usePathname: () => '/sellium/chat-console' }));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatViewBar } = await import('../ChatViewBar');

let late: Promise<void> | null = null;
function LateViewBar() {
  if (late) React.use(late);
  return <ChatViewBar views={[{ key: 'all', label: 'Todas', count: 4 }]} current="all" onSelect={() => {}} />;
}

const tree = () => (
  <ChatConsoleLayout userKey="u1" sidebar={<Suspense fallback={null}><LateViewBar /></Suspense>}>
    <div />
  </ChatConsoleLayout>
);

let root: Root | null = null;
beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = '';
  late = null;
});

describe('console hydration', () => {
  it('repeats the server markup, then applies the stored view bar fold', async () => {
    setViewport(1600);
    const host = document.createElement('div');
    host.innerHTML = renderToString(tree());
    document.body.append(host);
    window.localStorage.setItem('vantegrate.chat.console.u1.viewBarFolded', 'true');

    let arrive = () => {};
    late = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const recoverable: unknown[] = [];
    await act(async () => {
      root = hydrateRoot(host, tree(), { onRecoverableError: (error) => recoverable.push(error) });
    });
    await act(async () => {
      arrive();
      await late;
    });

    expect(recoverable).toEqual([]);
    expect(host.querySelector('nav')?.getAttribute('data-rail')).toBe('true');
  });
});
