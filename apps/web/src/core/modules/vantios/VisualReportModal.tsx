'use client';

import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bookmark, Check, Download } from 'lucide-react';
import type { EChartsType } from 'echarts/core';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { EChartCanvas } from './EChartCanvas';
import { readChartPalette } from './echartsTheme';
import {
  appDisplayName,
  formatCompactMoney,
  formatMoneyEs,
  formatSharePercent,
  reportToCsv,
} from './savedArtifacts';

export interface VisualReportModalProps {
  open: boolean;
  report: VantiosVisualReportDto | null;
  saved: boolean;
  saving?: boolean;
  loadingPeriod?: boolean;
  onClose: () => void;
  onSave: (report: VantiosVisualReportDto) => void;
  onChangePeriod: (report: VantiosVisualReportDto, periodKey: string) => void;
}

const ARCONTE_PERIODS = [
  { key: '30d', label: '30 días' },
  { key: '90d', label: '90 días' },
  { key: '365d', label: '365 días' },
];

const SELLIUM_PERIODS = [
  { key: '3m', label: '3 meses' },
  { key: '6m', label: '6 meses' },
  { key: '12m', label: '12 meses' },
];

function currentPeriodKey(report: VantiosVisualReportDto): string {
  if (report.appSlug === 'sellium') {
    return `${report.refreshQuery.months ?? 6}m`;
  }
  return `${report.refreshQuery.days ?? 90}d`;
}

export function VisualReportModal({
  open,
  report,
  saved,
  saving = false,
  loadingPeriod = false,
  onClose,
  onSave,
  onChangePeriod,
}: VisualReportModalProps) {
  const [c2Type, setC2Type] = useState<'bar' | 'donut'>('bar');
  const chart1Ref = useRef<EChartsType | null>(null);

  const evolutionOption = useMemo<ECBasicOption>(() => {
    if (!report) return {};
    const palette = readChartPalette();
    const totalSeries = report.primarySeries[0];
    const avgSeries = report.primarySeries[1];
    const labels = totalSeries?.labels ?? [];
    const totals = (totalSeries?.values ?? []).map((v) => Number(v) || 0);
    const avgs = (avgSeries?.values ?? []).map((v) => Number(v) || 0);
    const lowSample = Boolean(report.sampleWarning?.lowSample);

    return {
      animationDuration: 300,
      grid: { top: 30, right: 56, bottom: 26, left: 56 },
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
          const first = `<b>${p0.axisValue ?? ''}</b><br/>Total: <b>${formatMoneyEs(p0.value ?? 0, report.currency)}</b>`;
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
        data: [totalSeries?.name ?? 'Total', avgSeries?.name ?? 'Ticket promedio'].filter(Boolean),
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
        {
          type: 'value',
          axisLabel: {
            color: palette.warning,
            fontSize: 10.5,
            formatter: (v: number) => formatCompactMoney(v, report.currency),
          },
          splitLine: { show: false },
        },
      ],
      series: [
        ...(totalSeries
          ? [
              {
                name: totalSeries.name,
                type: 'bar',
                barMaxWidth: 30,
                data: totals,
                itemStyle: {
                  borderRadius: [6, 6, 0, 0],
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
                symbolSize: 6,
                data: avgs,
                lineStyle: { width: 2.2, color: palette.secondary },
                itemStyle: { color: palette.secondary },
              },
            ]
          : []),
      ],
    };
  }, [report]);

  const breakdownOption = useMemo<ECBasicOption>(() => {
    if (!report) return {};
    const palette = readChartPalette();
    const topItems = report.breakdown.slice(0, 6);
    const chartColors = [
      palette.primary,
      palette.info,
      palette.secondary,
      palette.success,
      palette.textMuted,
      palette.borderStrong,
    ];
    const totalSum = topItems.reduce((sum, r) => sum + (Number(r.total) || 0), 0);

    if (c2Type === 'donut') {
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
            return `<b>${item.name ?? ''}</b><br/>${formatMoneyEs(item.value ?? 0, report.currency)} (${item.percent ?? 0} %)`;
          },
        },
        legend: { bottom: 0, type: 'scroll', textStyle: { color: palette.textMuted, fontSize: 11 } },
        title: {
          text: formatCompactMoney(totalSum, report.currency),
          subtext: 'Total',
          left: 'center',
          top: '34%',
          textStyle: { fontSize: 15, fontWeight: 700, color: palette.textMain },
          subtextStyle: { fontSize: 11, color: palette.textMuted },
        },
        series: [
          {
            type: 'pie',
            radius: ['48%', '74%'],
            center: ['50%', '43%'],
            itemStyle: { borderColor: palette.surface, borderWidth: 2, borderRadius: 4 },
            label: { show: false },
            data: topItems.map((r) => ({ name: r.name, value: Number(r.total) || 0 })),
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
          const p0 = list[0] as { name?: string; value?: number } | undefined;
          return p0 ? `<b>${p0.name ?? ''}</b><br/>${formatMoneyEs(p0.value ?? 0, report.currency)}` : '';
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
              const item = x as { value?: number };
              return formatCompactMoney(item.value ?? 0, report.currency);
            },
            color: palette.textMain,
            fontSize: 11,
            fontWeight: 600,
          },
        },
      ],
    };
  }, [report, c2Type]);

  if (!report) return null;

  const periods = report.appSlug === 'sellium' ? SELLIUM_PERIODS : ARCONTE_PERIODS;
  const activePeriod = currentPeriodKey(report);
  const appLabel = appDisplayName(report.appSlug);

  const exportPng = () => {
    const chart = chart1Ref.current;
    if (!chart) return;
    const url = chart.getDataURL({ type: 'png', pixelRatio: 2 });
    const a = document.createElement('a');
    a.href = url;
    a.download = `vantios-${report.appSlug}-${activePeriod}.png`;
    a.click();
  };

  const exportCsv = () => {
    const csv = reportToCsv(report);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = `vantios-${report.appSlug}-${activePeriod}.csv`;
    a.click();
  };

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
          <div className="vantios-seg" role="group" aria-label="Período del reporte">
            {periods.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={activePeriod === p.key}
                disabled={loadingPeriod}
                onClick={() => onChangePeriod(report, p.key)}
              >
                {p.label}
              </button>
            ))}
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
              className="vantios-btn vantios-btn-primary vantios-btn-sm"
              disabled={saving || saved}
              onClick={() => onSave(report)}
            >
              {saved ? <Check size={13} aria-hidden="true" /> : <Bookmark size={13} aria-hidden="true" />}
              {saved ? 'En Guardados' : saving ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </div>

        {report.sampleWarning?.lowSample ? (
          <div className="vantios-sample-banner vantios-sample-banner-box" role="status">
            <AlertTriangle size={14} aria-hidden="true" />
            <div>
              <b>Muestra chica ({report.sampleWarning.documentCount}):</b> {report.sampleWarning.message}
              {report.sampleWarning.suggestedPeriod ? (
                <button
                  type="button"
                  className="vantios-sample-link"
                  disabled={loadingPeriod}
                  onClick={() => onChangePeriod(report, report.sampleWarning!.suggestedPeriod!)}
                >
                  Ampliar período →
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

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
            <EChartCanvas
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
                  onClick={() => setC2Type('bar')}
                >
                  Barras
                </button>
                <button
                  type="button"
                  aria-pressed={c2Type === 'donut'}
                  onClick={() => setC2Type('donut')}
                >
                  Donut
                </button>
              </div>
            </div>
            <EChartCanvas
              option={breakdownOption}
              className="vantios-mchart"
              ariaLabel={`Desglose por ${report.breakdownLabel}`}
            />
          </div>
        </div>

        <div className="vantios-vtable-wrap">
          <table className="vantios-vtable">
            <thead>
              <tr>
                <th>{report.breakdownLabel}</th>
                <th className="vantios-num">Ops.</th>
                <th>Participación</th>
                <th className="vantios-num">Promedio</th>
                <th className="vantios-num">Total {report.currency}</th>
              </tr>
            </thead>
            <tbody>
              {report.breakdown.map((row) => {
                const widthPct = Math.max(4, Math.min(100, Math.round(Number(row.sharePercent) || 0)));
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
                        <span className="vantios-share-pct">{formatSharePercent(row.sharePercent)}</span>
                      </span>
                    </td>
                    <td className="vantios-num">{formatMoneyEs(row.average, report.currency)}</td>
                    <td className="vantios-num">
                      <b>{formatMoneyEs(row.total, report.currency)}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}
