// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LoginAsBanner } from '../LoginAsBanner';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
let location: { href: string };
const paths = () => fetchMock.mock.calls.map((c) => `${(c[1] as RequestInit | undefined)?.method ?? 'GET'} ${c[0]}`);

beforeEach(() => {
  vi.useFakeTimers();
  location = { href: '/setup' };
  vi.stubGlobal('location', location);
  fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/auth/login-as/exit') return json({ success: true, redirectTo: '/setup/administracion/users?usuario=u1' });
    return json({ success: true, expiresIn: 900 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LoginAsBanner', () => {
  it('says who is being viewed, that actions are real and audited, and offers Salir', async () => {
    render(<LoginAsBanner userName="Ana Pérez" />);
    await act(async () => {});
    const banner = screen.getByRole('region', { name: 'Sesión «Ver como»' });
    expect(banner.textContent).toContain('Estás viendo como Ana Pérez');
    expect(banner.textContent).toContain('Las acciones son reales y quedan registradas a tu nombre');
    expect(screen.getByRole('button', { name: 'Salir' })).toBeTruthy();
  });

  it('Salir calls exit once and goes back to the user in Setup', async () => {
    render(<LoginAsBanner userName="Ana" />);
    await act(async () => {});
    fetchMock.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    });
    expect(paths()).toEqual(['POST /api/auth/login-as/exit']);
    expect(location.href).toBe('/setup/administracion/users?usuario=u1');
  });

  it('a failed exit keeps the banner, says so, and lets you retry', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/auth/login-as/exit' ? json({ error: 'x' }, 502) : json({ success: true, expiresIn: 900 }),
    );
    render(<LoginAsBanner userName="Ana" />);
    await act(async () => {});
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('No pudimos salir');
    expect(location.href).toBe('/setup');
    expect((screen.getByRole('button', { name: 'Salir' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('renews the view on mount and again at 80% of expiresIn, while the tab is open', async () => {
    const { unmount } = render(<LoginAsBanner userName="Ana" />);
    await act(async () => {});
    expect(paths()).toEqual(['POST /api/auth/login-as/refresh']);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(719_000);
    });
    expect(paths()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(paths()).toEqual(['POST /api/auth/login-as/refresh', 'POST /api/auth/login-as/refresh']);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000_000);
    });
    expect(paths()).toHaveLength(2);
  });

  it('a view the backend ended sends the admin back to Setup', async () => {
    fetchMock.mockImplementation(async () =>
      json({ ended: true, redirectTo: '/setup/administracion/users?usuario=u1' }, 401),
    );
    render(<LoginAsBanner userName="Ana" />);
    await act(async () => {});
    expect(location.href).toBe('/setup/administracion/users?usuario=u1');
  });

  it('a transient refresh failure keeps the view and retries later', async () => {
    fetchMock.mockImplementation(async () => json({ error: 'x' }, 502));
    render(<LoginAsBanner userName="Ana" />);
    await act(async () => {});
    expect(location.href).toBe('/setup');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(paths().length).toBeGreaterThan(1);
  });
});
