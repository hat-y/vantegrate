// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VantiosSavedArtifactDto, VantiosVisualReportDto } from '@vantegrate/api-types';
import { SavedArtifactsView } from '../SavedArtifactsView';

function reportFixture(id: string, appSlug: string, title: string): VantiosVisualReportDto {
  return {
    id,
    appSlug,
    title,
    periodLabel: 'Últimos 90 días',
    currency: 'ARS',
    documentCount: 42,
    chartType: 'bar_line',
    kpis: [
      { label: 'Total período', value: '$ 10.000.000' },
      { label: 'Documentos', value: '42 docs' },
    ],
    primarySeries: [{ name: 'Total ARS', kind: 'bar', labels: ['Oct', 'Nov'], values: ['4000000', '6000000'] }],
    breakdownLabel: appSlug === 'arconte' ? 'Proveedor' : 'Cliente',
    breakdown: [],
    refreshQuery: { source: appSlug, groupBy: appSlug === 'arconte' ? 'supplier' : 'customer', days: 90 },
    generatedAt: '2026-12-16T10:00:00Z',
  };
}

describe('SavedArtifactsView', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists visual_report and canvas artifacts, filters, refreshes, and deletes', async () => {
    const items: VantiosSavedArtifactDto[] = [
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

    const refreshed: VantiosSavedArtifactDto = {
      ...items[0],
      visualReport: { ...items[0].visualReport!, documentCount: 55 },
      refreshedAt: '2026-12-16T14:00:00Z',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/ai/saved/art-1/refresh') && init?.method === 'POST') {
        return new Response(JSON.stringify(refreshed), { status: 200 });
      }
      if (url.endsWith('/api/ai/saved/art-2') && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ items }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onOpenReport = vi.fn();
    const onCountChange = vi.fn();
    render(<SavedArtifactsView active onOpenReport={onOpenReport} onCountChange={onCountChange} />);

    await screen.findByText('Compras trimestrales');
    expect(screen.getByText('Resumen comercial diciembre')).toBeTruthy();
    expect(onCountChange).toHaveBeenCalledWith(2);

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

    fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));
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
  });
});
