// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => ({ refresh: vi.fn() }) }));

import { VantiosChat } from '../VantiosChat';

/** jsdom has no PointerEvent; give React's pointer handlers the fields they read. */
function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', el: Element, clientY: number) {
  const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, clientY, clientX: 0 });
  act(() => {
    el.dispatchEvent(event);
  });
}

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  resize(height: number) {
    this.height = height;
    this.dispatchEvent(new Event('resize'));
  }
}

let viewport: FakeViewport;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('max-width: 639px'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  viewport = new FakeViewport();
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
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
  Reflect.deleteProperty(window, 'visualViewport');
});

const tab = () => screen.getByRole('button', { name: 'Abrir VantiOS' });
// By id: a closed sheet is aria-hidden, so it has no accessible name to query by.
const sheet = () => document.querySelector('#vantios-panel') as HTMLElement;
const composer = () => screen.getByLabelText('Mensaje para VantiOS') as HTMLTextAreaElement;

async function openSheet() {
  fireEvent.click(tab());
  await waitFor(() => expect(sheet().getAttribute('data-open')).toBe('true'));
}

describe('VantiOS mobile sheet', () => {
  it('shows the bottom tab instead of the desktop button, and opens the sheet with the composer focused', async () => {
    render(<div data-testid="app"><VantiosChat username="Lucía Fernández" /></div>);
    expect(document.querySelector('.vantios-fab-wrap')).toBeNull();
    expect(tab().getAttribute('aria-expanded')).toBe('false');
    expect(tab().querySelector('svg.vantios-logo')?.getAttribute('aria-hidden')).toBe('true');
    expect(tab().querySelector('.vantios-mark')).toBeNull();
    expect(tab().querySelector('img')).toBeNull();
    expect(sheet().getAttribute('data-open')).toBe('false');

    await openSheet();
    expect(screen.getByRole('dialog', { name: 'VantiOS' })).toBe(sheet());
    expect(tab().getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(composer()));
    expect(within(sheet()).getByText('Hola, Lucía')).toBeTruthy();
    expect(within(sheet()).getAllByText('Arconte · Mesa de entrada').length).toBeGreaterThan(0);
  });

  it('renders no attach, microphone or camera controls unless the backend enables attachments', async () => {
    render(<VantiosChat username="Lucía" />);
    await openSheet();
    expect(within(sheet()).queryByRole('button', { name: /adjunt|micr|voz|c[aá]mara/i })).toBeNull();
  });

  it('offers the attach button in the sheet when the backend enables it, still with no microphone or camera', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/ai/attachments/config'
          ? new Response(
              JSON.stringify({ enabled: true, maxMb: 10, maxFiles: 5, accept: ['image/png'] }),
              { status: 200 },
            )
          : new Response('{}', { status: 404 }),
      ),
    );
    render(<VantiosChat username="Lucía" />);
    await openSheet();
    const attach = await within(sheet()).findByRole('button', { name: 'Adjuntar archivos' });
    expect(attach.className).toContain('vantios-attach');
    expect(within(sheet()).queryByRole('button', { name: /micr|voz|c[aá]mara/i })).toBeNull();
  });

  it('closes with Esc and with the close button, returning focus to the tab', async () => {
    render(<VantiosChat username="Lucía" />);
    tab().focus();
    await openSheet();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(sheet().getAttribute('data-open')).toBe('false'));
    expect(document.activeElement).toBe(tab());

    await openSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: /Cerrar VantiOS/ }));
    await waitFor(() => expect(sheet().getAttribute('data-open')).toBe('false'));
    expect(document.activeElement).toBe(tab());
  });

  it('makes the rest of the page inert and locks body scroll only while open', async () => {
    const { container: app } = render(<VantiosChat username="Lucía" />); // the app's mount node
    expect(app.hasAttribute('inert')).toBe(false);
    await openSheet();
    expect(app.hasAttribute('inert')).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    expect(sheet().hasAttribute('inert')).toBe(false);

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(app.hasAttribute('inert')).toBe(false));
    expect(document.body.style.overflow).toBe('');
  });

  it('closes when the grabber is dragged past 30% of the height and snaps back on a short drag', async () => {
    render(<VantiosChat username="Lucía" />);
    await openSheet();
    const grabber = screen.getByTestId('vantios-grabber');

    pointer('pointerDown', grabber, 100);
    pointer('pointerMove', grabber, 140);
    expect(sheet().style.transform).toBe('translateY(40px)');
    pointer('pointerUp', grabber, 140);
    expect(sheet().getAttribute('data-open')).toBe('true');
    expect(sheet().style.transform).toBe('');

    pointer('pointerDown', grabber, 100);
    pointer('pointerMove', grabber, 500); // 400px of an 800px viewport
    pointer('pointerUp', grabber, 500);
    await waitFor(() => expect(sheet().getAttribute('data-open')).toBe('false'));
    expect(sheet().style.transform).toBe('');
  });

  it('moves the composer above the virtual keyboard when visualViewport resizes', async () => {
    render(<VantiosChat username="Lucía" />);
    await openSheet();
    expect(sheet().style.getPropertyValue('--vantios-kb')).toBe('0px');

    act(() => viewport.resize(500));
    expect(sheet().style.getPropertyValue('--vantios-kb')).toBe('300px');
    expect(sheet().getAttribute('data-keyboard')).toBe('true');

    act(() => viewport.resize(800));
    expect(sheet().style.getPropertyValue('--vantios-kb')).toBe('0px');
    expect(sheet().getAttribute('data-keyboard')).toBe('false');
  });

  it('offers a back arrow in history and preferences', async () => {
    render(<VantiosChat username="Lucía" />);
    await openSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Preferencias de VantiOS' }));
    expect(within(sheet()).getByRole('region', { name: 'Preferencias de VantiOS' }).hasAttribute('hidden')).toBe(false);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Volver a la conversación' }));
    expect(within(sheet()).getByRole('region', { name: 'Conversación' }).hasAttribute('hidden')).toBe(false);
  });
});
