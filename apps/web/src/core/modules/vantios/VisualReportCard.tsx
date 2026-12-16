'use client';

import React, { useMemo } from 'react';
import { AlertTriangle, Bookmark, Check, Maximize2 } from 'lucide-react';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import { EChartCanvas } from './EChartCanvas';
import { readChartPalette } from './echartsTheme';
import { appDisplayName, formatCompactMoney, formatMoneyEs } from './savedArtifacts';

export interface VisualReportCardProps {
  report: VantiosVisualReportDto;
  saved: boolean;
  saving?: boolean;
  widening?: boolean;
  onSave: (report: VantiosVisualReportDto) => void;
  onExpand: (report: VantiosVisualReportDto) => void;
  onWidenPeriod?: (report: VantiosVisualReportDto, suggestedPeriod: string) => void;
}

function widenButtonLabel(suggestedPeriod: string): string {
  switch (suggestedPeriod) {
    case '90d':
      return 'Ampliar a 90 días';
    case '365d':
      return 'Ampliar a 365 días';
    case '6m':
      return 'Ampliar a 6 meses';
    case '12m':
      return 'Ampliar a 12 meses';
    default:
      return 'Ampliar período';
  }
}

export function VisualReportCard({
  report,
  saved,
  saving = false,
  widening = false,
  onSave,
  onExpand,
  onWidenPeriod,
}: VisualReportCardProps) {
  const option = useMemo<ECBasicOption>(() => {
    const palette = readChartPalette();
    const totalSeries = report.primarySeries[0];
    const avgSeries = report.primarySeries[1];
    const labels = totalSeries?.labels ?? [];
    const totals = (totalSeries?.values ?? []).map((v) => Number(v) || 0);
    const avgs = (avgSeries?.values ?? []).map((v) => Number(v) || 0);
    const lowSample = Boolean(report.sampleWarning?.lowSample);

    return {
      animationDuration: 300,
      grid: { top: 26, right: 12, bottom: 26, left: 52 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { axisValue?: string; value?: number } | undefined;
          const second = list[1] as { value?: number } | undefined;
          if (!first) return '';
          const totalLine = `<b>${first.axisValue ?? ''}</b><br/>Total: <b>${formatMoneyEs(first.value ?? 0, report.currency)}</b>`;
          return second
            ? `${totalLine}<br/>Prom.: <b>${formatMoneyEs(second.value ?? 0, report.currency)}</b>`
            : totalLine;
        },
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 9,
        itemHeight: 9,
        textStyle: { color: palette.textMuted, fontSize: 10.5 },
        data: [totalSeries?.name ?? 'Total', avgSeries?.name ?? 'Ticket prom.'].filter(Boolean),
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: palette.borderSubtle } },
        axisTick: { show: false },
        axisLabel: { color: palette.textMuted, fontSize: 10.5, interval: 0, overflow: 'truncate', width: 72 },
      },
      yAxis: [
        {
          type: 'value',
          splitNumber: 3,
          axisLabel: {
            color: palette.textMuted,
            fontSize: 10,
            formatter: (v: number) => formatCompactMoney(v, report.currency),
          },
          splitLine: { lineStyle: { color: palette.borderSubtle, type: 'dashed' } },
        },
        { type: 'value', show: false },
      ],
      series: [
        ...(totalSeries
          ? [
              {
                name: totalSeries.name,
                type: 'bar',
                barMaxWidth: 26,
                data: totals,
                itemStyle: {
                  borderRadius: [5, 5, 0, 0],
                  color: lowSample ? palette.warning : palette.primary,
                },
              },
            ]
          : []),
        ...(avgSeries && avgs.length > 0
          ? [
              {
                name: avgSeries.name,
                type: 'line',
                yAxisIndex: 1,
                smooth: 0.35,
                symbol: 'circle',
                symbolSize: 5,
                data: avgs,
                lineStyle: { width: 2, color: palette.secondary },
                itemStyle: { color: palette.secondary },
              },
            ]
          : []),
      ],
    };
  }, [report]);

  const warning = report.sampleWarning;
  const appName = appDisplayName(report.appSlug);

  return (
    <section className="vantios-vchart" aria-label={report.title}>
      <div className="vantios-vchart-hd">
        <div>
          <b>{report.title}</b>
          <span className="vantios-vchart-sub">
            {appName} · {report.periodLabel} · {report.currency}
          </span>
        </div>
        <div className="vantios-vchart-acts">
          <button
            type="button"
            className="vantios-btn vantios-btn-sm"
            disabled={saving || saved}
            onClick={() => onSave(report)}
          >
            {saved ? <Check size={13} aria-hidden="true" /> : <Bookmark size={13} aria-hidden="true" />}
            {saved ? 'En Guardados' : saving ? 'Guardando...' : 'Guardar'}
          </button>
          <button
            type="button"
            className="vantios-btn vantios-btn-primary vantios-btn-sm"
            onClick={() => onExpand(report)}
          >
            <Maximize2 size={13} aria-hidden="true" />
            Ampliar
          </button>
        </div>
      </div>

      {warning?.lowSample ? (
        <div className="vantios-sample-banner" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <div>
            <b>Muestra chica ({warning.documentCount}):</b> {warning.message}
            {warning.suggestedPeriod && onWidenPeriod ? (
              <button
                type="button"
                className="vantios-sample-link"
                disabled={widening}
                onClick={() => onWidenPeriod(report, warning.suggestedPeriod!)}
              >
                {widening ? 'Actualizando...' : `${widenButtonLabel(warning.suggestedPeriod)} →`}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="vantios-kpi3">
        {report.kpis.slice(0, 3).map((kpi) => (
          <div key={kpi.label}>
            <span>{kpi.label}</span>
            <b>{kpi.value}</b>
            {kpi.detail ? (
              <small data-tone={kpi.tone ?? 'ok'}>{kpi.detail}</small>
            ) : null}
          </div>
        ))}
      </div>

      {report.primarySeries.length > 0 && report.primarySeries[0].labels.length > 0 ? (
        <EChartCanvas
          option={option}
          className="vantios-inline-echart"
          ariaLabel={`Gráfico ${report.title}`}
        />
      ) : (
        <p className="vantios-vchart-empty">No hay movimientos en este período para graficar.</p>
      )}

      <div className="vantios-vchart-foot">
        <span>Datos en vivo de {appName}</span>
        <span>{report.documentCount} registros</span>
      </div>
    </section>
  );
}
