// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { useLocalStorage, useLocalStorageString } from '../useLocalStorage';

function Probe({ k = 'k1', initial = 'init' }: { k?: string; initial?: string }) {
  const [value, setValue, hydrated] = useLocalStorage<string>(k, initial);
  return (
    <div>
      <span data-testid="value">{value}</span>
      <span data-testid="hydrated">{String(hydrated)}</span>
      <button onClick={() => setValue('next')}>set</button>
      <button onClick={() => setValue((p) => `${p}+`)}>append</button>
    </div>
  );
}

function RawProbe() {
  const [value, setValue] = useLocalStorageString('raw1', 'r0');
  return (
    <div>
      <span data-testid="raw">{value}</span>
      <button onClick={() => setValue('plain')}>set-raw</button>
    </div>
  );
}

beforeEach(() => {
  // Node 25+ leaves localStorage undefined unless --localstorage-file is set,
  // and jsdom then skips installing its own.
  if (typeof window.localStorage?.clear !== 'function') {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => {
          store.set(key, String(value));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
        key: (index: number) => [...store.keys()][index] ?? null,
        get length() {
          return store.size;
        },
      },
    });
  }
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe('useLocalStorage', () => {
  it('returns the initial value when nothing is stored, hydrated on the client', () => {
    render(<Probe />);
    expect(screen.getByTestId('value').textContent).toBe('init');
    expect(screen.getByTestId('hydrated').textContent).toBe('true');
  });

  it('server render uses the initial value even if something is stored', () => {
    window.localStorage.setItem('k1', JSON.stringify('stored'));
    const html = renderToString(<Probe />);
    expect(html).toContain('init');
    expect(html).not.toContain('stored');
  });

  it('reads the stored value on the client', () => {
    window.localStorage.setItem('k1', JSON.stringify('stored'));
    render(<Probe />);
    expect(screen.getByTestId('value').textContent).toBe('stored');
  });

  it('falls back to initial on invalid JSON', () => {
    window.localStorage.setItem('k1', '{not json');
    render(<Probe />);
    expect(screen.getByTestId('value').textContent).toBe('init');
  });

  it('writes in the setter (value and functional update) as JSON', () => {
    render(<Probe />);
    fireEvent.click(screen.getByText('set'));
    expect(screen.getByTestId('value').textContent).toBe('next');
    expect(window.localStorage.getItem('k1')).toBe(JSON.stringify('next'));
    fireEvent.click(screen.getByText('append'));
    expect(screen.getByTestId('value').textContent).toBe('next+');
    expect(window.localStorage.getItem('k1')).toBe(JSON.stringify('next+'));
  });

  it('syncs two instances in the same tab', () => {
    render(
      <>
        <Probe />
        <Probe />
      </>,
    );
    fireEvent.click(screen.getAllByText('set')[0]);
    const values = screen.getAllByTestId('value').map((n) => n.textContent);
    expect(values).toEqual(['next', 'next']);
  });

  it('syncs from another tab through the storage event', () => {
    render(<Probe />);
    act(() => {
      window.localStorage.setItem('k1', JSON.stringify('from-other-tab'));
      window.dispatchEvent(new StorageEvent('storage', { key: 'k1' }));
    });
    expect(screen.getByTestId('value').textContent).toBe('from-other-tab');
  });

  it('useLocalStorageString stores the raw string without JSON encoding', () => {
    render(<RawProbe />);
    expect(screen.getByTestId('raw').textContent).toBe('r0');
    fireEvent.click(screen.getByText('set-raw'));
    expect(screen.getByTestId('raw').textContent).toBe('plain');
    expect(window.localStorage.getItem('raw1')).toBe('plain');
  });
});
