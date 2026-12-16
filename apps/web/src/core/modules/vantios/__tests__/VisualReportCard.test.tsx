// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import { VisualReportCard } from '../VisualReportCard';

afterEach(cleanup);

function sampleReport(overrides?: Partial<VantiosVisualReportDto>): VantiosVisualReportDto {
  return {
    id: 'rep-1',
    appSlug: 'arconte',
    title: 'Compras por mes y top proveedores',
    periodLabel: 'Últimos 30 días',
    currency: 'ARS',
    documentCount: 4,
    chartType: 'bar_line',
    sampleWarning: {
      lowSample: true,
      documentCount: 4,
      recommendedMinDocuments: 15,
      suggestedPeriod: '90d',
      message:
        'Con apenas 4 comprobantes en este período, un solo movimiento cambia mucho los porcentajes y el ticket promedio.',
    },
    kpis: [
      { label: 'Total período', value: '$ 1.854.040', detail: 'ARS', tone: 'ok' },
      { label: 'Documentos', value: '4 docs', detail: 'Muestra chica', tone: 'warn' },
      { label: 'Ticket promedio', value: '$ 463.510', detail: 'Por comprobante', tone: 'warn' },
      { label: 'Principal', value: '64,9 %', detail: 'Andinos', tone: 'warn' },
    ],
    primarySeries: [
      { name: 'Total ARS', kind: 'bar', labels: ['Andinos', 'Norte'], values: ['1204000.00', '412500.00'] },
      { name: 'Ticket prom.', kind: 'line', labels: ['Andinos', 'Norte'], values: ['1204000.00', '412500.00'] },
    ],
    breakdownLabel: 'Proveedor',
    breakdown: [
      {
        name: 'Transportes Andinos S.A.',
        count: 1,
        sharePercent: '64.9',
        average: '1204000.00',
        total: '1204000.00',
      },
    ],
    refreshQuery: {
      source: 'arconte',
      groupBy: 'supplier',
      days: 30,
      chartType: 'bar_line',
      limit: 20,
    },
    generatedAt: '2026-12-16T12:00:00Z',
    ...overrides,
  };
}

describe('VisualReportCard', () => {
  it('renders KPIs, low-sample caveat with widen trigger, and zero infra jargon', () => {
    const onSave = vi.fn();
    const onExpand = vi.fn();
    const onWidenPeriod = vi.fn();

    render(
      <VisualReportCard
        report={sampleReport()}
        saved={false}
        onSave={onSave}
        onExpand={onExpand}
        onWidenPeriod={onWidenPeriod}
      />,
    );

    expect(screen.getByText('Compras por mes y top proveedores')).toBeTruthy();
    expect(screen.getByText('Arconte · Últimos 30 días · ARS')).toBeTruthy();
    expect(screen.getByText('$ 1.854.040')).toBeTruthy();
    expect(screen.getByText('4 docs')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Muestra chica (4)');

    expect(document.body.textContent).not.toMatch(/SQL RLS|ai_saved_artifacts|Ver JSON/i);

    fireEvent.click(screen.getByRole('button', { name: /Ampliar a 90 días/i }));
    expect(onWidenPeriod).toHaveBeenCalledWith(expect.objectContaining({ id: 'rep-1' }), '90d');

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ampliar' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('hides low-sample banner when sampleWarning is absent and marks saved state', () => {
    render(
      <VisualReportCard
        report={sampleReport({ sampleWarning: undefined, documentCount: 248 })}
        saved
        onSave={vi.fn()}
        onExpand={vi.fn()}
      />,
    );

    expect(screen.queryByRole('status')).toBeNull();
    const savedBtn = screen.getByRole('button', { name: 'En Guardados' }) as HTMLButtonElement;
    expect(savedBtn.disabled).toBe(true);
  });
});
