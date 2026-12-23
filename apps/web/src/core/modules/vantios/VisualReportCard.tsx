'use client';

import React, { useMemo } from 'react';
import { Bookmark, Maximize2 } from 'lucide-react';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import { LazyEChartCanvas } from './LazyEChartCanvas';
import { readChartPalette } from './chartPalette';
import {
  appDisplayName,
  escapeHtml,
  formatCompactMoney,
  formatMoneyEs,
  rowCurrency,
  splitByCurrency,
} from './savedArtifacts';

export interface VisualReportCardProps {
  report: VantiosVisualReportDto;
  saved: boolean;
  saving?: boolean;
  onSave: (report: VantiosVisualReportDto) => void;
  onExpand: (report: VantiosVisualReportDto) => void;
}

function buildDonutSlices(report: VantiosVisualReportDto) {
  const rows = report.breakdown;
  if (rows.length <= 6) {
    return rows.map((r) => ({ name: r.name, value: Number(r.total) || 0 }));
  }
  const top = rows.slice(0, 5).map((r) => ({ name: r.name, value: Number(r.total) || 0 }));
  const othersTotal = rows.slice(5).reduce((sum, r) => sum + (Number(r.total) || 0), 0);
  if (othersTotal > 0) top.push({ name: 'Otros', value: othersTotal });
  return top;
}

export function buildReportCardOption(report: VantiosVisualReportDto): ECBasicOption {
  const palette = readChartPalette();
  const chartColors = [
    palette.primary,
    palette.info,
    palette.secondary,
    palette.success,
    palette.textMuted,
    palette.borderStrong,
  ];

  if (report.chartType === 'donut' && report.breakdown.length > 0) {
    const slices = buildDonutSlices(report);
    const totalSum = slices.reduce((sum, item) => sum + item.value, 0);
    return {
      animationDuration: 280,
      color: chartColors,
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (raw: unknown) => {
          const item = raw as { name?: string; value?: number; percent?: number };
          const safeName = escapeHtml(item.name ?? '');
          return `<b>${safeName}</b><br/>${formatMoneyEs(item.value ?? 0, rowCurrency(report, item.name))} (${item.percent ?? 0} %)`;
        },
      },
      legend: {
        bottom: 0,
        type: 'scroll',
        itemWidth: 9,
        itemHeight: 9,
        textStyle: { color: palette.textMuted, fontSize: 10.5 },
      },
      // Amounts of different currencies have no total.
      ...(splitByCurrency(report)
        ? {}
        : {
          title: {
            text: formatCompactMoney(totalSum, report.currency),
            subtext: 'Total',
            left: 'center',
            top: '31%',
            textStyle: { fontSize: 13, fontWeight: 700, color: palette.textMain },
            subtextStyle: { fontSize: 10, color: palette.textMuted },
          },
          }),
      series: [
        {
          type: 'pie',
          radius: ['52%', '76%'],
          center: ['50%', '41%'],
          itemStyle: { borderColor: palette.surface, borderWidth: 2, borderRadius: 4 },
          label: { show: false },
          data: slices,
        },
      ],
    };
  }

  if (report.chartType === 'bar' && report.breakdown.length > 0) {
    const top = [...report.breakdown.slice(0, 8)].reverse();
    return {
      animationDuration: 280,
      grid: { top: 8, right: 56, bottom: 10, left: 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { name?: string; axisValue?: string; value?: number } | undefined;
          if (!first) return '';
          const safeName = escapeHtml(first.name ?? first.axisValue ?? '');
          return `<b>${safeName}</b><br/>${formatMoneyEs(first.value ?? 0, rowCurrency(report, first.name))}`;
        },
      },
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category',
        data: top.map((r) => r.name),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.textMain, fontSize: 11, width: 108, overflow: 'truncate' },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 16,
          data: top.map((r, i) => ({
            value: Number(r.total) || 0,
            itemStyle: {
              borderRadius: [0, 5, 5, 0],
              color:
                i === top.length - 1
                  ? palette.primary
                  : i === top.length - 2
                    ? palette.info
                    : palette.textMuted,
            },
          })),
          label: {
            show: true,
            position: 'right',
            formatter: (raw: unknown) => {
              const item = raw as { name?: string; value?: number };
              return formatCompactMoney(item.value ?? 0, rowCurrency(report, item.name));
            },
            color: palette.textMain,
            fontSize: 10.5,
            fontWeight: 600,
          },
        },
      ],
    };
  }

  const totalSeries = report.primarySeries[0];
  const avgSeries = report.primarySeries[1];
  const labels = totalSeries?.labels ?? [];
  const totals = (totalSeries?.values ?? []).map((v) => Number(v) || 0);
  const avgs = (avgSeries?.values ?? []).map((v) => Number(v) || 0);

  if (report.chartType === 'line') {
    return {
      animationDuration: 280,
      grid: { top: 22, right: 12, bottom: 24, left: 52 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { axisValue?: string; value?: number } | undefined;
          if (!first) return '';
          return `<b>${escapeHtml(first.axisValue ?? '')}</b><br/>Total: <b>${formatMoneyEs(first.value ?? 0, report.currency)}</b>`;
        },
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: palette.borderSubtle } },
        axisTick: { show: false },
        axisLabel: { color: palette.textMuted, fontSize: 10.5, interval: 'auto', overflow: 'truncate', width: 64 },
      },
      yAxis: {
        type: 'value',
        splitNumber: 3,
        axisLabel: {
          color: palette.textMuted,
          fontSize: 10,
          formatter: (v: number) => formatCompactMoney(v, report.currency),
        },
        splitLine: { lineStyle: { color: palette.borderSubtle, type: 'dashed' } },
      },
      series: totalSeries
        ? [
            {
              name: totalSeries.name,
              type: 'line',
              smooth: 0.35,
              symbol: 'circle',
              symbolSize: 6,
              data: totals,
              lineStyle: { width: 2.4, color: palette.primary },
              itemStyle: { color: palette.primary },
              areaStyle: { color: palette.primary, opacity: 0.1 },
            },
          ]
        : [],
    };
  }

  return {
    animationDuration: 280,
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
        const totalLine = `<b>${escapeHtml(first.axisValue ?? '')}</b><br/>Total: <b>${formatMoneyEs(first.value ?? 0, report.currency)}</b>`;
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
                color: palette.primary,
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
}

export function VisualReportCard({
  report,
  saved,
  saving = false,
  onSave,
  onExpand,
}: VisualReportCardProps) {
  const option = useMemo<ECBasicOption>(() => buildReportCardOption(report), [report]);
  const appName = appDisplayName(report.appSlug);
  const isSingleChart = report.viewMode === 'single_chart';
  const hasChartData =
    report.chartType === 'donut' || report.chartType === 'bar'
      ? report.breakdown.length > 0 || (report.primarySeries[0]?.labels.length ?? 0) > 0
      : report.primarySeries.length > 0 && report.primarySeries[0].labels.length > 0;

  return (
    <section
      className="vantios-vchart"
      data-view-mode={isSingleChart ? 'single_chart' : 'full_report'}
      aria-label={report.title}
    >
      <div className="vantios-vchart-hd">
        <div className="vantios-vchart-hd-row">
          <div className="vantios-vchart-title-wrap">
            <b>{report.title}</b>
            <span className="vantios-vchart-sub">
              {appName} · {report.periodLabel} · {report.currency}
            </span>
          </div>
          <div className="vantios-vchart-acts">
            <button
              type="button"
              className="vantios-ib vantios-ib-sm vantios-bookmark-btn"
              aria-label={saved ? 'En Guardados' : 'Guardar en Guardados'}
              title={saved ? 'En Guardados' : 'Guardar en Guardados'}
              aria-pressed={saved}
              disabled={saving || saved}
              onClick={() => onSave(report)}
            >
              <Bookmark size={14} fill={saved ? 'currentColor' : 'none'} aria-hidden="true" />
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
      </div>

      {!isSingleChart && report.kpis.length > 0 ? (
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
      ) : null}

      {hasChartData ? (
        <LazyEChartCanvas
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
