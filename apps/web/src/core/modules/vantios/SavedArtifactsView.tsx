'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import type { VantiosSavedArtifactDto, VantiosVisualReportDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { EChartCanvas } from './EChartCanvas';
import { readChartPalette } from './echartsTheme';
import {
  appDisplayName,
  deleteSavedArtifact,
  listSavedArtifacts,
  refreshSavedArtifact,
} from './savedArtifacts';

export interface SavedArtifactsViewProps {
  active: boolean;
  onOpenReport: (report: VantiosVisualReportDto, savedId: string) => void;
  onCountChange?: (count: number) => void;
}

type KindFilter = 'all' | 'visual_report' | 'canvas';
type AppFilter = 'all' | 'arconte' | 'sellium';

function buildSparkOption(report: VantiosVisualReportDto): ECBasicOption {
  const palette = readChartPalette();
  const series = report.primarySeries[0];
  const values = (series?.values ?? []).map((v) => Number(v) || 0);
  const lineColor = report.appSlug === 'sellium' ? palette.success : palette.primary;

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
        lineStyle: { width: 2, color: lineColor },
        areaStyle: { color: lineColor, opacity: 0.12 },
      },
    ],
  };
}

function formatStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
}

export function SavedArtifactsView({
  active,
  onOpenReport,
  onCountChange,
}: SavedArtifactsViewProps) {
  const [items, setItems] = useState<VantiosSavedArtifactDto[] | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [appFilter, setAppFilter] = useState<AppFilter>('all');
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<VantiosSavedArtifactDto | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const onCountRef = useCallback(
    (n: number) => {
      onCountChange?.(n);
    },
    [onCountChange],
  );

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await listSavedArtifacts();
        if (cancelled) return;
        setProblem(null);
        setItems(list);
        onCountRef(list.length);
      } catch {
        if (cancelled) return;
        setProblem('No pudimos cargar tus elementos guardados.');
        setItems((prev) => prev ?? []);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, onCountRef]);

  const filtered = useMemo(() => {
    if (!items) return [];
    return items.filter(
      (item) =>
        (kindFilter === 'all' || (item.kind as string) === kindFilter) &&
        (appFilter === 'all' || item.appSlug.toLowerCase() === appFilter),
    );
  }, [items, kindFilter, appFilter]);

  const handleRefresh = async (item: VantiosSavedArtifactDto) => {
    setRefreshingId(item.id);
    setProblem(null);
    try {
      const updated = await refreshSavedArtifact(item.id);
      setItems((prev) => (prev ?? []).map((x) => (x.id === item.id ? updated : x)));
    } catch {
      setProblem('No pudimos actualizar ese reporte.');
    } finally {
      setRefreshingId(null);
    }
  };

  const confirmDelete = async () => {
    const target = toDelete;
    if (!target) return;
    setToDelete(null);
    setProblem(null);
    try {
      await deleteSavedArtifact(target.id);
      setItems((prev) => {
        const next = (prev ?? []).filter((x) => x.id !== target.id);
        onCountChange?.(next.length);
        return next;
      });
    } catch {
      setProblem('No se pudo quitar el elemento. Probá de nuevo.');
    }
  };

  return (
    <div>
      <p className="vantios-saved-head">
        Tus reportes y análisis guardados para volver a consultar o actualizar con datos del momento.
      </p>

      <div className="vantios-saved-filters" role="group" aria-label="Tipo de guardado">
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={kindFilter === 'all'}
          onClick={() => setKindFilter('all')}
        >
          Todos ({items?.length ?? 0})
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={kindFilter === 'visual_report'}
          onClick={() => setKindFilter('visual_report')}
        >
          Estadísticas
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={kindFilter === 'canvas'}
          onClick={() => setKindFilter('canvas')}
        >
          Canvas
        </button>
      </div>

      <div className="vantios-saved-filters" role="group" aria-label="Aplicación">
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={appFilter === 'all'}
          onClick={() => setAppFilter('all')}
        >
          Todas las apps
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={appFilter === 'arconte'}
          onClick={() => setAppFilter('arconte')}
        >
          Arconte
        </button>
        <button
          type="button"
          className="vantios-fchip-btn"
          aria-pressed={appFilter === 'sellium'}
          onClick={() => setAppFilter('sellium')}
        >
          Sellium
        </button>
      </div>

      {problem ? (
        <p className="vantios-inline-error" role="alert">
          {problem}
        </p>
      ) : null}

      {items === null ? (
        <p className="vantios-hnote">Cargando guardados…</p>
      ) : filtered.length === 0 ? (
        <p className="vantios-hnote">Todavía no guardaste reportes ni análisis con estos filtros.</p>
      ) : (
        filtered.map((item) => {
          const isVisual = (item.kind as string) === 'visual_report';
          const report = item.visualReport;
          const dateStr = formatStamp(item.refreshedAt ?? item.updatedAt);

          if (!isVisual || !report) {
            return (
              <div key={item.id} className="vantios-saved-card">
                <div className="vantios-saved-badges">
                  <span className="vantios-pill-info">Canvas</span>
                  <span className="vantios-pill-navy">{appDisplayName(item.appSlug)}</span>
                  {dateStr ? <span className="vantios-pill-neutral">{dateStr}</span> : null}
                </div>
                <b className="vantios-saved-title">{item.title}</b>
                {item.canvasExcerpt ? (
                  <p className="vantios-canvas-preview">{item.canvasExcerpt}</p>
                ) : null}
                <div className="vantios-saved-row">
                  <span className="vantios-saved-note">Nota guardada</span>
                  <button
                    type="button"
                    className="vantios-btn vantios-btn-sm"
                    aria-label={`Quitar ${item.title}`}
                    onClick={() => setToDelete(item)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    Quitar
                  </button>
                </div>
              </div>
            );
          }

          const kpi0 = report.kpis[0];
          const kpi1 = report.kpis[1];
          const hasSpark =
            report.primarySeries.length > 0 && report.primarySeries[0].values.length > 0;

          return (
            <div key={item.id} className="vantios-saved-card">
              <div className="vantios-saved-badges">
                <span className="vantios-pill-navy">{appDisplayName(item.appSlug)}</span>
                <span
                  className={
                    report.sampleWarning?.lowSample
                      ? 'vantios-pill-warn'
                      : 'vantios-pill-neutral'
                  }
                >
                  {report.periodLabel}
                  {dateStr ? ` · ${dateStr}` : ''}
                </span>
              </div>
              <b className="vantios-saved-title">{item.title}</b>
              <div className="vantios-saved-meta">
                {kpi0 ? (
                  <span>
                    {kpi0.label}: <b>{kpi0.value}</b>
                  </span>
                ) : null}
                {kpi1 ? (
                  <span>
                    {kpi1.label}: <b>{kpi1.value}</b>
                  </span>
                ) : null}
              </div>
              {hasSpark ? (
                <EChartCanvas
                  option={buildSparkOption(report)}
                  className="vantios-spark"
                  ariaLabel={`Tendencia de ${item.title}`}
                />
              ) : null}
              <div className="vantios-saved-row">
                <div className="vantios-saved-acts">
                  <button
                    type="button"
                    className="vantios-btn vantios-btn-sm"
                    disabled={refreshingId === item.id}
                    onClick={() => void handleRefresh(item)}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    {refreshingId === item.id ? 'Actualizando…' : 'Actualizar datos'}
                  </button>
                  <button
                    type="button"
                    className="vantios-btn vantios-btn-sm"
                    aria-label={`Quitar ${item.title}`}
                    onClick={() => setToDelete(item)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
                <button
                  type="button"
                  className="vantios-btn vantios-btn-primary vantios-btn-sm"
                  onClick={() => onOpenReport(report, item.id)}
                >
                  Abrir
                </button>
              </div>
            </div>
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
        onConfirm={() => void confirmDelete()}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
