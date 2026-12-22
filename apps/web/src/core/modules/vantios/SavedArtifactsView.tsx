'use client';

import React, { useMemo, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosSavedArtifactDto, VantiosVisualReportDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { LazyEChartCanvas } from './LazyEChartCanvas';
import { readChartPalette } from './echartsTheme';
import { VantiosQueryBoundary } from './VantiosQueryBoundary';
import {
  appDisplayName,
  useDeleteSavedArtifactMutation,
  useRefreshSavedArtifactMutation,
  useSavedArtifactsQuery,
} from './savedArtifacts';

export type SavedFilter = 'all' | 'arconte' | 'sellium' | 'canvas';

export interface SavedArtifactsViewProps {
  active: boolean;
  onOpenReport: (report: VantiosVisualReportDto, savedId: string) => void;
  filter?: SavedFilter;
  onFilterChange?: (next: SavedFilter) => void;
}

function buildSparkOption(report: VantiosVisualReportDto): ECBasicOption {
  const palette = readChartPalette();
  const accent = report.appSlug === 'sellium' ? palette.success : palette.primary;

  if (report.chartType === 'donut' && report.breakdown.length > 0) {
    const slices = report.breakdown
      .slice(0, 5)
      .map((r) => ({ name: r.name, value: Number(r.total) || 0 }));
    return {
      animation: false,
      color: [accent, palette.info, palette.secondary, palette.warning, palette.textMuted],
      series: [
        {
          type: 'pie',
          radius: ['45%', '86%'],
          center: ['50%', '50%'],
          silent: true,
          label: { show: false },
          itemStyle: { borderColor: palette.surface, borderWidth: 1.5 },
          data: slices,
        },
      ],
    };
  }

  if (report.chartType === 'bar' && report.breakdown.length > 0) {
    const vals = report.breakdown.slice(0, 6).map((r) => Number(r.total) || 0);
    return {
      animation: false,
      grid: { top: 4, bottom: 4, left: 2, right: 2 },
      xAxis: { type: 'category', show: false, data: vals.map((_, i) => i) },
      yAxis: { type: 'value', show: false },
      series: [
        {
          type: 'bar',
          barMaxWidth: 14,
          data: vals,
          itemStyle: { borderRadius: [3, 3, 0, 0], color: accent },
        },
      ],
    };
  }

  const series = report.primarySeries[0];
  const values = (series?.values ?? []).map((v) => Number(v) || 0);
  return {
    animation: false,
    grid: { top: 4, bottom: 4, left: 4, right: 4 },
    xAxis: { type: 'category', show: false, data: values.map((_, i) => i) },
    yAxis: { type: 'value', show: false },
    series: [
      {
        type: 'line',
        smooth: 0.4,
        showSymbol: false,
        data: values,
        lineStyle: { width: 2, color: accent },
        areaStyle: { color: accent, opacity: 0.12 },
      },
    ],
  };
}

function formatStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
}

function SavedArtifactsViewInner({
  active,
  onOpenReport,
  filter: controlledFilter,
  onFilterChange,
}: SavedArtifactsViewProps) {
  const [localFilter, setLocalFilter] = useState<SavedFilter>('all');
  const [toDelete, setToDelete] = useState<VantiosSavedArtifactDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filter = controlledFilter ?? localFilter;
  const setFilter = (next: SavedFilter) => {
    if (onFilterChange) onFilterChange(next);
    else setLocalFilter(next);
  };

  const query = useSavedArtifactsQuery({ enabled: active });
  const deleteMutation = useDeleteSavedArtifactMutation();
  const refreshMutation = useRefreshSavedArtifactMutation();

  const items = useMemo(() => query.data ?? [], [query.data]);
  const hasCanvas = useMemo(
    () => items.some((item) => (item.kind as string) === 'canvas'),
    [items],
  );
  const effectiveFilter = filter === 'canvas' && !hasCanvas ? 'all' : filter;

  const filtered = useMemo(() => {
    if (effectiveFilter === 'all') return items;
    if (effectiveFilter === 'canvas') {
      return items.filter((item) => (item.kind as string) === 'canvas');
    }
    return items.filter((item) => item.appSlug.toLowerCase() === effectiveFilter);
  }, [items, effectiveFilter]);

  const loadFailed = query.isError && items.length === 0;

  const handleRefresh = (id: string) => {
    setActionError(null);
    refreshMutation.mutate(id, {
      onError: () => setActionError('No pudimos actualizar ese reporte.'),
    });
  };

  const confirmDelete = () => {
    const target = toDelete;
    if (!target) return;
    setToDelete(null);
    setActionError(null);
    deleteMutation.mutate(target.id, {
      onError: () => setActionError('No se pudo quitar el elemento. Probá de nuevo.'),
    });
  };

  const refreshingId = refreshMutation.isPending ? refreshMutation.variables : null;

  return (
    <div>
      <p className="vantios-saved-head">
        Tus análisis y estadísticas guardadas para consultar o actualizar con datos actuales.
      </p>

      <div className="vantios-saved-filters" role="group" aria-label="Filtrar guardados">
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={effectiveFilter === 'all'}
          onClick={() => setFilter('all')}
        >
          {loadFailed ? 'Todos' : `Todos (${items.length})`}
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={effectiveFilter === 'arconte'}
          onClick={() => setFilter('arconte')}
        >
          Arconte
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={effectiveFilter === 'sellium'}
          onClick={() => setFilter('sellium')}
        >
          Sellium
        </button>
        {hasCanvas ? (
          <button
            type="button"
            className="vantios-fchip-btn"
            aria-pressed={effectiveFilter === 'canvas'}
            onClick={() => setFilter('canvas')}
          >
            Canvas
          </button>
        ) : null}
      </div>

      {actionError ? (
        <p className="vantios-inline-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {query.isError ? (
        <div className="vantios-hmore" role="alert">
          <p className="vantios-inline-error">No pudimos cargar tus elementos guardados.</p>
          <button type="button" className="vantios-btn" onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : null}

      {query.isPending && items.length === 0 ? (
        <p className="vantios-hnote">Cargando guardados…</p>
      ) : loadFailed ? null : filtered.length === 0 ? (
        <p className="vantios-hnote">Todavía no guardaste reportes ni análisis con estos filtros.</p>
      ) : (
        filtered.map((item) => {
          const isVisual = (item.kind as string) === 'visual_report';
          const report = item.visualReport;
          const stamp = item.refreshedAt ? formatStamp(item.refreshedAt) : '';

          if (!isVisual || !report) {
            return (
              <article key={item.id} className="vantios-saved-card">
                <div className="vantios-saved-head-row">
                  <div className="vantios-saved-badges">
                    <span className="vantios-pill-navy">{appDisplayName(item.appSlug)}</span>
                    <span className="vantios-pill-info">{isVisual ? 'Reporte' : 'Canvas'}</span>
                  </div>
                  <div className="vantios-saved-acts">
                    <button
                      type="button"
                      className="vantios-ib vantios-ib-sm"
                      aria-label={`Quitar ${item.title}`}
                      title="Quitar"
                      onClick={() => setToDelete(item)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <b className="vantios-saved-title">{item.title}</b>
                {isVisual ? (
                  <p className="vantios-hnote">
                    Sin acceso: ya no podés ver algunos datos que este reporte necesita.
                  </p>
                ) : item.canvasExcerpt ? (
                  <p className="vantios-canvas-preview">{item.canvasExcerpt}</p>
                ) : null}
              </article>
            );
          }

          const kpi0 = report.kpis[0];
          const hasSpark =
            (report.chartType === 'donut' && report.breakdown.length > 0) ||
            (report.chartType === 'bar' && report.breakdown.length > 0) ||
            (report.primarySeries.length > 0 && report.primarySeries[0].values.length > 0);

          return (
            <article key={item.id} className="vantios-saved-card">
              <div className="vantios-saved-head-row">
                <div className="vantios-saved-badges">
                  <span className="vantios-pill-navy">{appDisplayName(item.appSlug)}</span>
                  <span className="vantios-pill-neutral">
                    {report.periodLabel}
                    {stamp ? ` · ${stamp}` : ''}
                  </span>
                </div>
                <div className="vantios-saved-acts">
                  <button
                    type="button"
                    className="vantios-ib vantios-ib-sm"
                    aria-label="Actualizar datos"
                    title="Actualizar datos"
                    disabled={refreshingId === item.id}
                    onClick={() => handleRefresh(item.id)}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="vantios-ib vantios-ib-sm"
                    aria-label={`Quitar ${item.title}`}
                    title="Quitar"
                    onClick={() => setToDelete(item)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <button
                type="button"
                className="vantios-saved-open"
                onClick={() => onOpenReport(report, item.id)}
              >
                <b className="vantios-saved-title">{item.title}</b>
                <div className="vantios-saved-kpi">
                  {kpi0 ? <strong>{kpi0.value}</strong> : null}
                  <span>
                    {kpi0 ? `${kpi0.label} · ` : ''}
                    {report.documentCount} registros
                  </span>
                </div>
                {hasSpark ? (
                  <LazyEChartCanvas
                    deferUntilVisible
                    option={buildSparkOption(report)}
                    className="vantios-spark"
                    ariaLabel={`Vista previa de ${item.title}`}
                  />
                ) : null}
              </button>
            </article>
          );
        })
      )}

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        title="¿Quitar de Guardados?"
        description="Esta acción quita el elemento de tu lista de guardados."
        message={
          toDelete
            ? `Vas a quitar «${toDelete.title}». Podés volver a generarlo desde una conversación cuando quieras.`
            : ''
        }
        confirmLabel="Quitar"
        cancelLabel="Cancelar"
        destructive
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

export function SavedArtifactsView(props: SavedArtifactsViewProps) {
  return (
    <VantiosQueryBoundary>
      <SavedArtifactsViewInner {...props} />
    </VantiosQueryBoundary>
  );
}
