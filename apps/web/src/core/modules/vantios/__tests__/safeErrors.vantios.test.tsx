// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';
import { MessageRow } from '../MessageRow';
import { VantiosChat } from '../VantiosChat';
import { SavedArtifactsView } from '../SavedArtifactsView';
import { HistoryView } from '../Views';

vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => ({ refresh: vi.fn() }) }));

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const offline = () => vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const history = (onOpen: (id: string) => Promise<boolean>) => (
  <HistoryView currentThreadId={null} appIcons={{}} busy={false} onOpen={onOpen} onDeleted={() => {}} />
);

describe('VantiOS failures', () => {
  it('shows a failed history load with a retry, not as no conversations', async () => {
    offline();
    render(history(async () => true));
    expect(await screen.findByText('No se pudo cargar el historial.')).toBeTruthy();
    expect(screen.queryByText('Todavía no hay conversaciones.')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => reply({ items: [], nextCursor: null })));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Todavía no hay conversaciones.')).toBeTruthy();
    expect(screen.queryByText('No se pudo cargar el historial.')).toBeNull();
  });

  it('says when a conversation cannot be opened', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [{ id: 't1', title: 'Cierre', updatedAt: '' }], nextCursor: null })),
    );
    render(history(async () => false));
    fireEvent.click(await screen.findByRole('button', { name: 'Cierre' }));
    expect(await screen.findByText('No se pudo abrir la conversación. Probá de nuevo.')).toBeTruthy();
  });

  it('shows a failed load of saved items with a retry, not as none saved', async () => {
    offline();
    render(<SavedArtifactsView active onOpenReport={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.queryByText(/Todavía no guardaste/)).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => reply({ items: [] })));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText(/Todavía no guardaste/)).toBeTruthy());
  });

  it('never shows the raw text of a failed run', () => {
    render(
      <MessageRow
        message={{
          id: 'a',
          role: 'assistant',
          content: '',
          steps: [],
          streaming: false,
          stopped: false,
          confirm: null,
          error: { code: 'UPSTREAM', message: 'openrouter returned HTTP 500', retryable: false },
        }}
        username="Ana"
        showSteps
        onResume={() => {}}
        onDecide={() => {}}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('El turno no se pudo completar.');
  });
});

describe('VantiOS report save failure', () => {
  it('says the report was not saved and leaves the action available', async () => {
    window.sessionStorage.setItem('vantios-thread', 't1');
    seedNavigationForTests([
      createNavApp({
        id: 'arconte',
        label: 'Arconte',
        icon: 'arconte',
        tabs: [{ id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' }],
      }),
    ]);
    const report = {
      id: 'rep-1',
      appSlug: 'arconte',
      title: 'Compras por mes',
      periodLabel: 'Últimos 30 días',
      currency: 'ARS',
      documentCount: 1,
      chartType: 'bar',
      viewMode: 'full_report',
      kpis: [],
      primarySeries: [],
      breakdownLabel: 'Proveedor',
      breakdown: [],
      refreshQuery: { source: 'arconte', groupBy: 'supplier', days: 30, chartType: 'bar', viewMode: 'full_report', limit: 20 },
      generatedAt: '2026-12-16T12:00:00Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        if (url === '/api/ai/threads/t1') {
          return reply({ messages: [{ id: 'm1', role: 'assistant', content: 'Listo', visualReports: [report] }] });
        }
        if (url === '/api/ai/saved' && init.method === 'POST') return reply({}, 500);
        if (url === '/api/ai/saved') return reply({ items: [] });
        return reply({}, 404);
      }),
    );
    render(<VantiosChat username="Ana" />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
    const save = await screen.findByRole('button', { name: 'Guardar en Guardados' });
    fireEvent.click(save);
    expect(await screen.findByText('No se pudo guardar el reporte. Probá de nuevo.')).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Guardar en Guardados' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    resetNavigationStore();
  });
});
