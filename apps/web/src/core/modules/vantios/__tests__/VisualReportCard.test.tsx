// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import { buildReportCardOption, VisualReportCard } from '../VisualReportCard';
import { VisualReportModal } from '../VisualReportModal';
import { reportToCsv } from '../savedArtifacts';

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
    viewMode: 'full_report',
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
      {
        name: 'Total ARS',
        kind: 'bar',
        labels: ['Lun 9', 'Mar 10'],
        values: ['1204000.00', '412500.00'],
      },
      {
        name: 'Ticket prom.',
        kind: 'line',
        labels: ['Lun 9', 'Mar 10'],
        values: ['1204000.00', '412500.00'],
      },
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
      viewMode: 'full_report',
      limit: 20,
    },
    generatedAt: '2026-12-16T12:00:00Z',
    ...overrides,
  };
}

describe('a report split by currency (T23)', () => {
  const split = () =>
    sampleReport({
      chartType: 'donut',
      breakdownLabel: 'Moneda',
      breakdown: [
        { name: 'ARS', count: 3, sharePercent: '60', average: '100.00', total: '300.00' },
        { name: 'USD', count: 2, sharePercent: '40', average: '10.00', total: '20.00' },
      ],
      refreshQuery: { source: 'arconte', groupBy: 'currency', chartType: 'donut' },
    });

  it('shows each amount in its own currency and never adds them', () => {
    const option = buildReportCardOption(split()) as unknown as {
      title?: { text?: string };
      tooltip: { formatter: (x: unknown) => string };
    };
    expect(option.title).toBeUndefined();
    expect(option.tooltip.formatter({ name: 'USD', value: 20, percent: 40 })).toContain('USD 20');
    render(<VisualReportModal open report={split()} saved={false} onSave={vi.fn()} onClose={vi.fn()} />);
    const table = screen.getByRole('table');
    expect(table.textContent).toContain('$ 300');
    expect(table.textContent).toContain('USD 20');
    expect(table.textContent).not.toContain('$ 20');
    expect(screen.getByRole('columnheader', { name: 'Total' })).toBeTruthy();
    expect(reportToCsv(split()).split('\n')[0]).toBe('Moneda,Operaciones,ParticipacionPct,Promedio,Total');
  });
});

describe('VisualReportCard', () => {
  it('renders KPIs, icon-only Bookmark, and never renders a yellow sample banner or infra jargon', () => {
    const onSave = vi.fn();
    const onExpand = vi.fn();

    render(
      <VisualReportCard
        report={sampleReport()}
        saved={false}
        onSave={onSave}
        onExpand={onExpand}
      />,
    );

    expect(screen.getByText('Compras por mes y top proveedores')).toBeTruthy();
    expect(screen.getByText('Arconte · Últimos 30 días · ARS')).toBeTruthy();
    expect(screen.getByText('$ 1.854.040')).toBeTruthy();
    expect(screen.getByText('4 docs')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: /Ampliar a/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/SQL RLS|ai_saved_artifacts|Ver JSON/i);

    const saveBtn = screen.getByRole('button', { name: 'Guardar en Guardados' });
    expect(saveBtn.getAttribute('aria-pressed')).toBe('false');
    expect(saveBtn.textContent?.trim()).toBe('');
    fireEvent.click(saveBtn);
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ampliar' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('marks icon-only Bookmark as pressed and disabled when already saved', () => {
    render(
      <VisualReportCard
        report={sampleReport({ sampleWarning: undefined, documentCount: 248 })}
        saved
        onSave={vi.fn()}
        onExpand={vi.fn()}
      />,
    );

    const savedBtn = screen.getByRole('button', { name: 'En Guardados' }) as HTMLButtonElement;
    expect(savedBtn.disabled).toBe(true);
    expect(savedBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('hides KPI strip in single_chart mode and escapes HTML inside chart tooltips (XSS hardening)', () => {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const singleReport = sampleReport({
      chartType: 'donut',
      viewMode: 'single_chart',
      breakdown: [
        {
          name: xssPayload,
          count: 2,
          sharePercent: '100.0',
          average: '5000.00',
          total: '10000.00',
        },
      ],
    });

    render(
      <VisualReportCard
        report={singleReport}
        saved={false}
        onSave={vi.fn()}
        onExpand={vi.fn()}
      />,
    );

    expect(screen.queryByText('$ 1.854.040')).toBeNull();
    expect(screen.queryByText('Total período')).toBeNull();

    const opt = buildReportCardOption(singleReport) as {
      tooltip?: { formatter?: (raw: unknown) => string };
      series?: Array<{ type?: string }>;
    };
    expect(opt.series?.[0]?.type).toBe('pie');
    const html = opt.tooltip?.formatter?.({ name: xssPayload, value: 10000, percent: 100 }) ?? '';
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('VisualReportModal', () => {
  it('omits hardcoded period buttons and yellow banner, uses Spanish Circular label, and hides KPIs in single_chart', () => {
    render(
      <VisualReportModal
        open
        report={sampleReport({
          chartType: 'donut',
          viewMode: 'single_chart',
          periodLabel: '9 dic a 13 dic',
        })}
        saved={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: '30 días' })).toBeNull();
    expect(screen.queryByRole('button', { name: '90 días' })).toBeNull();
    expect(screen.queryByRole('button', { name: '365 días' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Donut' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('$ 1.854.040')).toBeNull();

    expect(screen.getByText('9 dic a 13 dic')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Circular' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Barras' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Línea' })).toBeTruthy();
  });
});
