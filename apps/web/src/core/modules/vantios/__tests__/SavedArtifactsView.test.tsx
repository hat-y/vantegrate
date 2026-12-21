// @vitest-environment jsdom
import React from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VantiosSavedArtifactDto, VantiosVisualReportDto } from '@vantegrate/api-types';
import { createTestQueryClient } from '@/core/lib/query/testUtils';
import { SavedArtifactsView } from '../SavedArtifactsView';

function reportFixture(id: string, appSlug: string, title: string): VantiosVisualReportDto {
  return {
    id,
    appSlug,
    title,
    periodLabel: '9 dic a 13 dic',
    currency: 'ARS',
    documentCount: 42,
    chartType: 'bar_line',
    viewMode: 'full_report',
    kpis: [
      { label: 'Total período', value: '$ 10.000.000' },
      { label: 'Documentos', value: '42 docs' },
    ],
    primarySeries: [
      {
        name: 'Total ARS',
        kind: 'bar',
        labels: ['Lun 9', 'Mar 10'],
        values: ['4000000', '6000000'],
      },
    ],
    breakdownLabel: appSlug === 'arconte' ? 'Proveedor' : 'Cliente',
    breakdown: [],
    refreshQuery: {
      source: appSlug,
      groupBy: appSlug === 'arconte' ? 'supplier' : 'customer',
      from: '2026-12-09',
      to: '2026-12-13',
    },
    generatedAt: '2026-12-16T10:00:00Z',
  };
}

function makeItems(): VantiosSavedArtifactDto[] {
  return [
    {
      id: 'art-1',
      kind: 'visual_report' as VantiosSavedArtifactDto['kind'],
      appSlug: 'arconte',
      title: 'Compras trimestrales',
      visualReport: reportFixture('r1', 'arconte', 'Compras trimestrales'),
      createdAt: '2026-12-15T10:00:00Z',
      updatedAt: '2026-12-15T10:00:00Z',
    },
    {
      id: 'art-2',
      kind: 'canvas' as VantiosSavedArtifactDto['kind'],
      appSlug: 'sellium',
      title: 'Resumen comercial diciembre',
      canvasExcerpt: 'Nota operativa guardada.',
      createdAt: '2026-12-16T10:00:00Z',
      updatedAt: '2026-12-16T10:00:00Z',
    },
  ];
}

describe('SavedArtifactsView', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('uses React Query + AbortSignal, filters in one compact row, refreshes, and optimistically deletes', async () => {
    let serverItems = makeItems();
    const refreshed: VantiosSavedArtifactDto = {
      ...serverItems[0],
      visualReport: { ...serverItems[0].visualReport!, documentCount: 55 },
      refreshedAt: '2026-12-16T14:00:00Z',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ai/saved/art-1/refresh') && init?.method === 'POST') {
        serverItems = serverItems.map((it) => (it.id === 'art-1' ? refreshed : it));
        return new Response(JSON.stringify(refreshed), { status: 200 });
      }
      if (url.endsWith('/api/ai/saved/art-2') && init?.method === 'DELETE') {
        serverItems = serverItems.filter((it) => it.id !== 'art-2');
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ items: serverItems }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onOpenReport = vi.fn();
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SavedArtifactsView active onOpenReport={onOpenReport} />
      </QueryClientProvider>,
    );

    await screen.findByText('Compras trimestrales');
    expect(screen.getByText('Resumen comercial diciembre')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/ai/saved',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
    expect(screen.queryByText('Compras trimestrales')).toBeNull();
    expect(screen.getByText('Resumen comercial diciembre')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Todos/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar datos' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/ai/saved/art-1/refresh',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    await screen.findByText(/55 registros/);

    fireEvent.click(screen.getByRole('button', { name: /^Compras trimestrales/ }));
    expect(onOpenReport).toHaveBeenCalledWith(
      expect.objectContaining({ documentCount: 55 }),
      'art-1',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Quitar Resumen comercial diciembre' }));
    await screen.findByText('¿Quitar de Guardados?');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/ai/saved/art-2', { method: 'DELETE' });
    });
    await waitFor(() => {
      expect(screen.queryByText('Resumen comercial diciembre')).toBeNull();
    });
  });

  it('rolls back optimistic delete if the server returns an error', async () => {
    const serverItems = makeItems();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ai/saved/art-2') && init?.method === 'DELETE') {
        return new Response('err', { status: 500 });
      }
      return new Response(JSON.stringify({ items: serverItems }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SavedArtifactsView active onOpenReport={vi.fn()} />
      </QueryClientProvider>,
    );

    await screen.findByText('Resumen comercial diciembre');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Resumen comercial diciembre' }));
    await screen.findByText('¿Quitar de Guardados?');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));

    await screen.findByRole('alert');
    expect(screen.getByText('Resumen comercial diciembre')).toBeTruthy();
  });

  it('shows a saved report the person can no longer read as «Sin acceso», without values', async () => {
    const hidden: VantiosSavedArtifactDto = {
      id: 'art-hidden',
      kind: 'visual_report' as VantiosSavedArtifactDto['kind'],
      appSlug: 'arconte',
      title: 'Gasto por proveedor',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ items: [hidden] }), { status: 200 })),
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <SavedArtifactsView active onOpenReport={vi.fn()} />
      </QueryClientProvider>,
    );

    await screen.findByText('Gasto por proveedor');
    expect(
      screen.getByText('Sin acceso: ya no podés ver algunos datos que este reporte necesita.'),
    ).toBeTruthy();
    expect(screen.getByText('Reporte')).toBeTruthy();
    expect(screen.queryByText('Canvas')).toBeNull();
  });
});
