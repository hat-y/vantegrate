// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosUsagePage } from '../VantiosUsagePage';
import { cap, stubVantiosApi, type Api } from './fixtures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

let api: Api;
beforeEach(() => {
  api = stubVantiosApi();
  api.aiApps.vantios = { ...api.aiApps.vantios, cap: cap(15000, 'warn') };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosUsagePage canChooseModels={false} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
async function renderPage() {
  mount();
  return screen.findByRole('button', { name: 'Cambiar' });
}

describe('VantiOS setup failures', () => {
  it('keeps the changes and shows no browser text when saving loses the network', async () => {
    api.capReply = () => {
      throw new TypeError('Failed to fetch');
    };
    fireEvent.click(await renderPage());
    const budget = screen.getByLabelText('Tope por mes') as HTMLInputElement;
    fireEvent.change(budget, { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: /Guardar/ }));
    expect(await screen.findByText('No se pudo guardar. Tus cambios siguen acá.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Failed to fetch');
    expect(budget.value).toBe('200');
  });

  it('offers to retry the month usage', async () => {
    const original = globalThis.fetch;
    let fail = true;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      fail && String(input).includes('/ai-usage') ? Promise.reject(new TypeError('x')) : original(input, init),
    );
    mount();
    expect(await screen.findByText('No se pudo cargar el consumo del mes.')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByText('No se pudo cargar el consumo del mes.')).toBeNull());
  });
});
