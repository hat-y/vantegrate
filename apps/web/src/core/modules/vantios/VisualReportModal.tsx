'use client';

import React, { useMemo, useRef, useState } from 'react';
import { Bookmark, Download } from 'lucide-react';
import type { EChartsType } from 'echarts/core';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { LazyEChartCanvas } from './LazyEChartCanvas';
import { readChartPalette } from './chartPalette';
import {
  appDisplayName,
  escapeHtml,
  formatCompactMoney,
  formatMoneyEs,
  rowCurrency,
  splitByCurrency,
  formatSharePercent,
  reportToCsv,
} from './savedArtifacts';

export interface VisualReportModalProps {
  open: boolean;
  report: VantiosVisualReportDto | null;
  saved: boolean;
  saving?: boolean;
  saveError?: string | null;
  onClose: () => void;
  onSave: (report: VantiosVisualReportDto) => void;
}

type ModalChartKind = 'bar' | 'donut' | 'line';

function resolveDefaultModalChart(report: VantiosVisualReportDto | null): ModalChartKind {
  if (!report) return 'bar';
  if (report.chartType === 'donut') return 'donut';
  if (report.chartType === 'line') return 'line';
  return 'bar';
}

export function VisualReportModal({
  open,
  report,
  saved,
  saving = false,
  saveError = null,
  onClose,
  onSave,
}: VisualReportModalProps) {
  const [c2Override, setC2Override] = useState<{ reportId: string; mode: 'bar' | 'donut' } | null>(
    null,
  );
  const [singleOverride, setSingleOverride] = useState<{
    reportId: string;
    mode: ModalChartKind;
  } | null>(null);
  const chart1Ref = useRef<EChartsType | null>(null);

  const c2Type: 'bar' | 'donut' =
    report && c2Override?.reportId === report.id
      ? c2Override.mode
      : report?.chartType === 'donut'
        ? 'donut'
        : 'bar';

  const singleMode: ModalChartKind =
    report && singleOverride?.reportId === report.id
      ? singleOverride.mode
      : resolveDefaultModalChart(report);

  const evolutionOption = useMemo<ECBasicOption>(() => {
    if (!report) return {};
    const palette = readChartPalette();
    const totalSeries = report.primarySeries[0];
    const avgSeries = report.primarySeries[1];
    const labels = totalSeries?.labels ?? [];
    const totals = (totalSeries?.values ?? []).map((v) => Number(v) || 0);
    const avgs = (avgSeries?.values ?? []).map((v) => Number(v) || 0);
    const linePrimary = report.chartType === 'line' || singleMode === 'line';

    return {
      animationDuration: 300,
      grid: { top: 30, right: avgSeries && !linePrimary ? 56 : 16, bottom: 26, left: 56 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (params: unknown) => {
          const ps = Array.isArray(params) ? params : [];
          const p0 = ps[0] as { axisValue?: string; value?: number } | undefined;
          const p1 = ps[1] as { value?: number } | undefined;
          if (!p0) return '';
          const first = `<b>${escapeHtml(p0.axisValue ?? '')}</b><br/>Total: <b>${formatMoneyEs(p0.value ?? 0, report.currency)}</b>`;
          return p1
            ? `${first}<br/>Promedio: <b>${formatMoneyEs(p1.value ?? 0, report.currency)}</b>`
            : first;
        },
      },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.textMuted, fontSize: 11 },
        data: [totalSeries?.name ?? 'Total', !linePrimary ? (avgSeries?.name ?? 'Ticket promedio') : '']
          .filter(Boolean),
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: palette.borderStrong } },
        axisTick: { show: false },
        axisLabel: { color: palette.textMuted, fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          axisLabel: {
            color: palette.textMuted,
            fontSize: 10.5,
            formatter: (v: number) => formatCompactMoney(v, report.currency),
          },
          splitLine: { lineStyle: { color: palette.borderSubtle, type: 'dashed' } },
        },
        ...(avgSeries && !linePrimary
          ? [
              {
                type: 'value',
                axisLabel: {
                  color: palette.warning,
                  fontSize: 10.5,
                  formatter: (v: number) => formatCompactMoney(v, report.currency),
                },
                splitLine: { show: false },
              },
            ]
          : []),
      ],
      series: [
        ...(totalSeries
          ? [
              linePrimary
                ? {
                    name: totalSeries.name,
                    type: 'line',
                    smooth: 0.35,
                    symbol: 'circle',
                    symbolSize: 6,
                    data: totals,
                    lineStyle: { width: 2.5, color: palette.primary },
                    itemStyle: { color: palette.primary },
                    areaStyle: { color: palette.primary, opacity: 0.1 },
                  }
                : {
                    name: totalSeries.name,
                    type: 'bar',
                    barMaxWidth: 30,
                    data: totals,
                    itemStyle: {
                      borderRadius: [6, 6, 0, 0],
                      color: palette.primary,
                    },
                  },
            ]
          : []),
        ...(avgSeries && avgs.length > 0 && !linePrimary
          ? [
              {
                name: avgSeries.name,
                type: 'line',
                yAxisIndex: 1,
                smooth: 0.35,
                symbol: 'circle',
                symbolSize: 6,
                data: avgs,
                lineStyle: { width: 2.2, color: palette.secondary },
                itemStyle: { color: palette.secondary },
              },
            ]
          : []),
      ],
    };
  }, [report, singleMode]);

  const breakdownOption = useMemo<ECBasicOption>(() => {
    if (!report) return {};
    const palette = readChartPalette();
    const topItems = report.breakdown.slice(0, 8);
    const chartColors = [
      palette.primary,
      palette.info,
      palette.secondary,
      palette.success,
      palette.textMuted,
      palette.borderStrong,
    ];
    const totalSum = topItems.reduce((sum, r) => sum + (Number(r.total) || 0), 0);
    const activeBreakdownType = report.viewMode === 'single_chart' ? singleMode : c2Type;

    if (activeBreakdownType === 'donut') {
      const slices = topItems.slice(0, 6);
      return {
        animationDuration: 300,
        color: chartColors,
        tooltip: {
          trigger: 'item',
          backgroundColor: palette.primaryStrong,
          borderWidth: 0,
          textStyle: { color: palette.surface, fontSize: 12 },
          formatter: (x: unknown) => {
            const item = x as { name?: string; value?: number; percent?: number };
            return `<b>${escapeHtml(item.name ?? '')}</b><br/>${formatMoneyEs(item.value ?? 0, rowCurrency(report, item.name))} (${item.percent ?? 0} %)`;
          },
        },
        legend: { bottom: 0, type: 'scroll', textStyle: { color: palette.textMuted, fontSize: 11 } },
        ...(splitByCurrency(report)
          ? {}
          : {
            title: {
              text: formatCompactMoney(totalSum, report.currency),
              subtext: 'Total',
              left: 'center',
              top: '34%',
              textStyle: { fontSize: 15, fontWeight: 700, color: palette.textMain },
              subtextStyle: { fontSize: 11, color: palette.textMuted },
            },
            }),
        series: [
          {
            type: 'pie',
            radius: ['48%', '74%'],
            center: ['50%', '43%'],
            itemStyle: { borderColor: palette.surface, borderWidth: 2, borderRadius: 4 },
            label: { show: false },
            data: slices.map((r) => ({ name: r.name, value: Number(r.total) || 0 })),
          },
        ],
      };
    }

    const rev = [...topItems].reverse();
    return {
      animationDuration: 300,
      grid: { top: 8, right: 64, bottom: 16, left: 10, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.primaryStrong,
        borderWidth: 0,
        textStyle: { color: palette.surface, fontSize: 12 },
        formatter: (ps: unknown) => {
          const list = Array.isArray(ps) ? ps : [];
          const p0 = list[0] as { name?: string; axisValue?: string; value?: number } | undefined;
          return p0
            ? `<b>${escapeHtml(p0.name ?? p0.axisValue ?? '')}</b><br/>${formatMoneyEs(p0.value ?? 0, rowCurrency(report, p0.name ?? p0.axisValue))}`
            : '';
        },
      },
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category',
        data: rev.map((r) => r.name),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.textMain, fontSize: 11.5, width: 125, overflow: 'truncate' },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 18,
          data: rev.map((r, i) => ({
            value: Number(r.total) || 0,
            itemStyle: {
              borderRadius: [0, 5, 5, 0],
              color:
                i === rev.length - 1
                  ? palette.primary
                  : i === rev.length - 2
                    ? palette.info
                    : palette.textMuted,
            },
          })),
          label: {
            show: true,
            position: 'right',
            formatter: (x: unknown) => {
              const item = x as { name?: string; value?: number };
              return formatCompactMoney(item.value ?? 0, rowCurrency(report, item.name));
            },
            color: palette.textMain,
            fontSize: 11,
            fontWeight: 600,
          },
        },
      ],
    };
  }, [report, c2Type, singleMode]);

  if (!report) return null;

  const appLabel = appDisplayName(report.appSlug);
  const isSingleChart = report.viewMode === 'single_chart';
  const fileSlug = `${report.appSlug}-${report.refreshQuery.groupBy}`;

  const exportPng = () => {
    const chart = chart1Ref.current;
    if (!chart) return;
    const url = chart.getDataURL({ type: 'png', pixelRatio: 2 });
    const a = document.createElement('a');
    a.href = url;
    a.download = `vantios-${fileSlug}.png`;
    a.click();
  };

  const exportCsv = () => {
    const csv = reportToCsv(report);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = `vantios-${fileSlug}.csv`;
    a.click();
  };

  const singleUsesSeries =
    singleMode === 'line' || (singleMode === 'bar' && report.breakdown.length === 0);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={report.title}
      description={`${appLabel} · ${report.periodLabel} · ${report.currency}`}
      size="xl"
    >
      <div className="vantios-vmodal">
        <div className="vantios-vmodal-toolbar">
          <div className="vantios-saved-badges">
            <span className="vantios-pill-navy">{appLabel}</span>
            <span className="vantios-pill-neutral">{report.periodLabel}</span>
            <span className="vantios-pill-neutral">{report.documentCount} registros</span>
          </div>
          <div className="vantios-vmodal-actions">
            <button type="button" className="vantios-btn vantios-btn-sm" onClick={exportPng}>
              <Download size={13} aria-hidden="true" />
              PNG
            </button>
            <button type="button" className="vantios-btn vantios-btn-sm" onClick={exportCsv}>
              <Download size={13} aria-hidden="true" />
              CSV
            </button>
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
          </div>
        </div>

        {saveError ? (
          <p className="vantios-inline-error" role="alert">
            {saveError}
          </p>
        ) : null}

        {isSingleChart ? (
          <div className="vantios-mcard">
            <div className="vantios-mcard-hd">
              <h3>
                {singleMode === 'line'
                  ? `Evolución (${report.periodLabel})`
                  : `Desglose por ${report.breakdownLabel.toLowerCase()}`}
              </h3>
              <div className="vantios-seg" role="group" aria-label="Tipo de gráfico">
                {report.breakdown.length > 0 ? (
                  <>
                    <button
                      type="button"
                      aria-pressed={singleMode === 'bar'}
                      onClick={() => setSingleOverride({ reportId: report.id, mode: 'bar' })}
                    >
                      Barras
                    </button>
                    <button
                      type="button"
                      aria-pressed={singleMode === 'donut'}
                      onClick={() => setSingleOverride({ reportId: report.id, mode: 'donut' })}
                    >
                      Circular
                    </button>
                  </>
                ) : null}
                {report.primarySeries.length > 0 ? (
                  <button
                    type="button"
                    aria-pressed={singleMode === 'line'}
                    onClick={() => setSingleOverride({ reportId: report.id, mode: 'line' })}
                  >
                    Línea
                  </button>
                ) : null}
              </div>
            </div>
            <LazyEChartCanvas
              option={singleUsesSeries ? evolutionOption : breakdownOption}
              className="vantios-mchart vantios-mchart-single"
              ariaLabel={report.title}
              onChartInstance={(inst) => {
                chart1Ref.current = inst;
              }}
            />
          </div>
        ) : (
          <>
            <div className="vantios-kpi4">
              {report.kpis.map((k) => (
                <div key={k.label} className="vantios-kcard">
                  <span>{k.label}</span>
                  <b>{k.value}</b>
                  {k.detail ? <small data-tone={k.tone ?? 'ok'}>{k.detail}</small> : null}
                </div>
              ))}
            </div>

            <div className="vantios-mgrid">
              <div className="vantios-mcard">
                <div className="vantios-mcard-hd">
                  <h3>Evolución ({report.periodLabel})</h3>
                </div>
                <LazyEChartCanvas
                  option={evolutionOption}
                  className="vantios-mchart"
                  ariaLabel={`Evolución de ${report.title}`}
                  onChartInstance={(inst) => {
                    chart1Ref.current = inst;
                  }}
                />
              </div>
              <div className="vantios-mcard">
                <div className="vantios-mcard-hd">
                  <h3>Top por {report.breakdownLabel.toLowerCase()}</h3>
                  <div className="vantios-seg" role="group" aria-label="Tipo de gráfico">
                    <button
                      type="button"
                      aria-pressed={c2Type === 'bar'}
                      onClick={() => setC2Override({ reportId: report.id, mode: 'bar' })}
                    >
                      Barras
                    </button>
                    <button
                      type="button"
                      aria-pressed={c2Type === 'donut'}
                      onClick={() => setC2Override({ reportId: report.id, mode: 'donut' })}
                    >
                      Circular
                    </button>
                  </div>
                </div>
                <LazyEChartCanvas
                  option={breakdownOption}
                  className="vantios-mchart"
                  ariaLabel={`Desglose por ${report.breakdownLabel}`}
                />
              </div>
            </div>
          </>
        )}

        {report.breakdown.length > 0 ? (
          <div className="vantios-vtable-wrap">
            <table className="vantios-vtable">
              <thead>
                <tr>
                  <th>{report.breakdownLabel}</th>
                  <th className="vantios-num">Ops.</th>
                  <th>Participación</th>
                  <th className="vantios-num">Promedio</th>
                  <th className="vantios-num">{splitByCurrency(report) ? 'Total' : `Total ${report.currency}`}</th>
                </tr>
              </thead>
              <tbody>
                {report.breakdown.map((row) => {
                  const widthPct = Math.max(
                    4,
                    Math.min(100, Math.round(Number(row.sharePercent) || 0)),
                  );
                  return (
                    <tr key={row.name}>
                      <td>
                        <b>{row.name}</b>
                      </td>
                      <td className="vantios-num">{row.count}</td>
                      <td>
                        <span className="vantios-share-cell">
                          <span className="vantios-barbg">
                            <span className="vantios-barfill" style={{ width: `${widthPct}%` }} />
                          </span>
                          <span className="vantios-share-pct">
                            {formatSharePercent(row.sharePercent)}
                          </span>
                        </span>
                      </td>
                      <td className="vantios-num">{formatMoneyEs(row.average, rowCurrency(report, row.name))}</td>
                      <td className="vantios-num">
                        <b>{formatMoneyEs(row.total, rowCurrency(report, row.name))}</b>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
