// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { CurrencySettingsPage } from '../CurrencySettingsPage';

/**
 * The network boundary is replaced by a small stateful fake of the BFF route
 * (`/api/setup/settings/currency`): it stores what was PUT and refuses what the
 * real backend refuses, so the page is tested through what the user sees.
 */
type Fake = {
  stored: string;
  puts: unknown[];
  forbidden: boolean;
  fail: boolean;
};

let fake: Fake;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  fake = { stored: 'ARS', puts: [], forbidden: false, fail: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('/api/setup/settings/currency');
      if (fake.forbidden) {
        return json({ message: 'missing capability', code: 'FORBIDDEN' }, 403);
      }
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { currency?: unknown };
        fake.puts.push(body);
        if (fake.fail) return json({ message: 'Error interno', code: 'X' }, 500);
        if (body.currency !== 'ARS' && body.currency !== 'USD') {
          return json({ message: 'validation failed', code: 'VALIDATION_ERROR' }, 400);
        }
        fake.stored = body.currency;
        return json({ currency: fake.stored });
      }
      return json({ currency: fake.stored });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <CurrencySettingsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const USD = /Dólar estadounidense/;
const ARS = /Peso argentino/;

function radio(name: RegExp): HTMLInputElement {
  return screen.getByRole('radio', { name }) as HTMLInputElement;
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
}

describe('CurrencySettingsPage', () => {
  it('shows the stored default selected and keeps Guardar disabled until it changes', async () => {
    fake.stored = 'USD';
    renderPage();
    await screen.findByRole('radio', { name: USD });
    expect(radio(USD).checked).toBe(true);
    expect(radio(ARS).checked).toBe(false);
    expect(saveButton().disabled).toBe(true);
  });

  it('saves the chosen currency, confirms it, and a reload shows the stored value', async () => {
    const { unmount } = renderPage();
    await screen.findByRole('radio', { name: USD });
    fireEvent.click(radio(USD));
    fireEvent.click(saveButton());
    await screen.findByText('Moneda por defecto actualizada.');
    expect(fake.puts).toEqual([{ currency: 'USD' }]);
    expect(fake.stored).toBe('USD');
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    unmount();

    renderPage();
    await screen.findByRole('radio', { name: USD });
    expect(radio(USD).checked).toBe(true);
  });

  it('does not send a request when the user goes back to the stored value', async () => {
    renderPage();
    await screen.findByRole('radio', { name: USD });
    fireEvent.click(radio(USD));
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(radio(ARS));
    expect(saveButton().disabled).toBe(true);
    fireEvent.submit(saveButton().closest('form') as HTMLFormElement);
    expect(fake.puts).toEqual([]);
  });

  it('tells the user when the save fails and keeps their choice', async () => {
    fake.fail = true;
    renderPage();
    await screen.findByRole('radio', { name: USD });
    fireEvent.click(radio(USD));
    fireEvent.click(saveButton());
    await screen.findByText('Error interno');
    expect(fake.stored).toBe('ARS');
    expect(radio(USD).checked).toBe(true);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it('replaces the form with a notice for a user without setup:manage (403)', async () => {
    fake.forbidden = true;
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No tenés permiso');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  });
});
