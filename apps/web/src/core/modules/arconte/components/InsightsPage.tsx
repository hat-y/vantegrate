'use client';

/**
 * Estadísticas (Arconte): what Arconte did with the documents of a period. Mirrors
 * design/arconte-os/03-insights.html with the real figures of `GET /api/v1/arconte/insights`:
 * range selector, Actualizar, KPI cards and the charts (volume, status, top suppliers, channels).
 * "Precios de compra" lists the priced lines of approved and exported documents in the same period.
 * An empty period says so. A failed request offers a retry. Neither one is filled with sample data.
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Banknote,
  Bell,
  CheckCircle2,
  Clock,
  FileText,
  RefreshCw,
  Timer,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { arconteDocuments } from '../lib/client';
import type { ArconteInsights } from '../lib/contract';
import { formatMoney, formatNumber } from '../lib/format';
import { BarList, StatusDonut, VolumeChart, sourceLabel, type Bar } from './InsightsCharts';
import PurchasePricesPanel from './PurchasePricesPanel';
import { dateParam, readInsightDays, useUrlPatch } from '../lib/urlState';
import { Btn, Card, FOCUS } from './ui';

const RANGES = [
  { days: 30, label: '30 días' },
  { days: 60, label: '60 días' },
  { days: 90, label: '90 días' },
  { days: 365, label: '1 año' },
  { days: 0, label: 'Todo' },
] as const;

type Tone = 'primary' | 'ok' | 'warn' | 'bad' | 'info';

const TONE: Record<Tone, { icon: string; glow: string }> = {
  primary: { icon: 'bg-primary-soft text-primary', glow: 'bg-primary-soft' },
  ok: { icon: 'bg-status-success-soft text-status-success', glow: 'bg-status-success-soft' },
  warn: { icon: 'bg-status-warning-soft text-status-warning', glow: 'bg-status-warning-soft' },
  bad: { icon: 'bg-status-danger-soft text-status-danger', glow: 'bg-status-danger-soft' },
  info: { icon: 'bg-status-info-soft text-status-info', glow: 'bg-status-info-soft' },
};

interface Kpi {
  id: string;
  label: string;
  value: string;
  hint: string;
  icon: LucideIcon;
  tone: Tone;
}

function kpisOf(d: ArconteInsights): Kpi[] {
  const int = (n: number) => formatNumber(n, 0, 0);
  const share = d.read > 0 ? `${Math.round((d.untouched / d.read) * 100)}%` : '—';
  const mainTotal = d.totals[0]?.total ?? 0;
  const otherCurrencies = d.totals.length > 1;
  return [
    {
      id: 'received',
      label: 'Documentos recibidos',
      value: int(d.received),
      hint: `${int(d.read)} leídos, ${int(d.failed)} con error`,
      icon: FileText,
      tone: 'primary',
    },
    {
      id: 'untouched',
      label: 'Leídos sin tocar',
      value: share,
      hint: `${int(d.untouched)} de ${int(d.read)} documentos leídos`,
      icon: CheckCircle2,
      tone: 'ok',
    },
    {
      id: 'waiting',
      label: 'En espera de una persona',
      value: int(d.waiting),
      hint: 'En revisión o validados sin aprobar',
      icon: UserRound,
      tone: 'warn',
    },
    {
      id: 'failed',
      label: 'Con error',
      value: int(d.failed),
      hint: 'No se pudieron leer',
      icon: AlertTriangle,
      tone: 'bad',
    },
    {
      id: 'alerts',
      label: 'Con alertas',
      value: int(d.withAlerts),
      hint: 'Se comparan con el historial del proveedor',
      icon: Bell,
      tone: 'warn',
    },
    {
      id: 'average',
      label: 'Tiempo promedio de lectura',
      value: d.averageSeconds ? `${formatNumber(d.averageSeconds, 1, 1)} s` : '—',
      hint: 'Por documento',
      icon: Timer,
      tone: 'info',
    },
    {
      id: 'hours',
      label: 'Horas de carga ahorradas',
      value: `${formatNumber(d.hoursSaved, 1, 1)} h`,
      hint: `Estimado: ${int(d.manualMinutes)} min por documento que nadie tocó`,
      icon: Clock,
      tone: 'primary',
    },
    {
      id: 'amount',
      label: 'Monto procesado',
      value: d.amountCurrency ? formatMoney(Number(d.amountProcessed), d.amountCurrency).replace(/,\d\d$/, '') : '—',
      hint: d.amountCurrency
        ? `En ${int(mainTotal)} documentos aprobados o exportados${otherCurrencies ? ' (más otras monedas)' : ''}`
        : 'Todavía no hay documentos aprobados',
      icon: Banknote,
      tone: 'ok',
    },
  ];
}

function KpiCard({ kpi }: { kpi: Kpi }) {
  const tone = TONE[kpi.tone];
  const Icon = kpi.icon;
  return (
    <article
      aria-label={kpi.label}
      className="relative min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-surface p-5 shadow-card"
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-6 -right-6 size-24 rounded-full opacity-45 ${tone.glow}`}
      />
      <div className="relative flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-muted">{kpi.label}</p>
          <p data-testid={`kpi-${kpi.id}`} className="mt-1 whitespace-nowrap font-display text-2xl font-bold leading-8">
            {kpi.value}
          </p>
        </div>
        <span aria-hidden="true" className={`grid size-10 flex-none place-items-center rounded-full ${tone.icon}`}>
          <Icon className="size-5" />
        </span>
      </div>
      <p className="relative mt-2 max-w-[88%] text-xs leading-4 text-text-muted">{kpi.hint}</p>
    </article>
  );
}

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function InsightsPage() {
  const { sp, replace } = useUrlPatch();
  const days = readInsightDays(sp.get('days'));
  const from = dateParam(sp.get('from'));
  const to = dateParam(sp.get('to'));
  const customRange = from !== '' || to !== '';
  const insightDays = days > 0 ? days : 365;
  const view = sp.get('view') === 'prices' ? 'prices' : 'activity';

  function setDays(next: number) {
    replace((p) => {
      if (next === 30) p.delete('days');
      else p.set('days', String(next));
      p.delete('from');
      p.delete('to');
    });
  }
  function setFrom(next: string) {
    replace((p) => {
      if (next) p.set('from', next);
      else p.delete('from');
    });
  }
  function setTo(next: string) {
    replace((p) => {
      if (next) p.set('to', next);
      else p.delete('to');
    });
  }
  function setView(next: 'activity' | 'prices') {
    replace((p) => {
      if (next === 'prices') p.set('view', 'prices');
      else p.delete('view');
    });
  }

  const query = useQuery({
    queryKey: ['arconte', 'insights', insightDays],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => arconteDocuments.insights(insightDays, signal),
  });
  const data = query.data;

  const suppliers: Bar[] =
    data?.topSuppliers.map((s) => ({
      key: s.key,
      label: s.key,
      value: Number(s.amount ?? 0),
      detail: `${formatNumber(s.total, 0, 0)} doc.`,
      amount: formatNumber(s.amount),
    })) ?? [];
  const sourceTotal = data?.bySource.reduce((sum, s) => sum + s.total, 0) ?? 0;
  const sources: Bar[] =
    data?.bySource.map((s) => ({
      key: s.key,
      label: sourceLabel(s.key),
      value: s.total,
      detail: `${formatNumber(s.total, 0, 0)} · ${sourceTotal ? Math.round((s.total / sourceTotal) * 100) : 0}%`,
    })) ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-text-main">Estadísticas</h1>
          <p className="mt-1 text-sm text-text-muted">
            {view === 'prices'
              ? 'Precios de compra de todos los artículos y proveedores, a partir de las facturas procesadas.'
              : 'Qué hizo Arconte con los documentos recibidos.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data ? (
            <span role="status" className="text-xs text-text-muted">
              Actualizado {clock(query.dataUpdatedAt)}
            </span>
          ) : null}
          <Btn disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className={`size-4 ${query.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
            Actualizar
          </Btn>
          <div
            role="group"
            aria-label="Período de recepción"
            className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-alt p-1"
          >
            {RANGES.map((r) => (
              <button
                key={r.days}
                type="button"
                aria-pressed={!customRange && days === r.days}
                onClick={() => {
                  setDays(r.days);
                  setFrom('');
                  setTo('');
                }}
                className={[
                  'rounded-md px-3 py-1 text-xs font-semibold',
                  FOCUS,
                  !customRange && days === r.days ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text-main',
                ].join(' ')}
              >
                {r.label}
              </button>
            ))}
            {view === 'prices' ? (
              <>
                <label className="flex items-center gap-1 px-1 text-xs font-semibold text-text-muted">
                  Desde
                  <input
                    type="date"
                    value={from}
                    max={to || undefined}
                    aria-label="Desde"
                    onChange={(ev) => setFrom(ev.target.value)}
                    className={`h-7 rounded-md border border-border-subtle bg-surface px-2 text-xs text-text-main ${FOCUS}`}
                  />
                </label>
                <label className="flex items-center gap-1 px-1 text-xs font-semibold text-text-muted">
                  Hasta
                  <input
                    type="date"
                    value={to}
                    min={from || undefined}
                    aria-label="Hasta"
                    onChange={(ev) => setTo(ev.target.value)}
                    className={`h-7 rounded-md border border-border-subtle bg-surface px-2 text-xs text-text-main ${FOCUS}`}
                  />
                </label>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div
        role="group"
        aria-label="Vista de estadísticas"
        className="flex w-fit items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-alt p-1"
      >
        {(
          [
            ['activity', 'Actividad'],
            ['prices', 'Precios de compra'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => setView(key)}
            className={[
              'min-h-9 rounded-md px-4 text-sm font-semibold',
              FOCUS,
              view === key ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text-main',
            ].join(' ')}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'prices' ? (
        <PurchasePricesPanel days={insightDays} from={from} to={to} />
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger"
        >
          <p>{query.error instanceof Error ? query.error.message : 'No se pudieron cargar las estadísticas.'}</p>
          <Btn className="mt-3" onClick={() => void query.refetch()}>
            Reintentar
          </Btn>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Cargando estadísticas" className="space-y-6">
          <p className="sr-only">Cargando estadísticas…</p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {['recibidos', 'sin-tocar', 'espera', 'monto'].map((id) => (
              <div key={id} className="min-h-32 rounded-xl border border-border-subtle bg-surface shadow-card" />
            ))}
          </div>
          <div className="min-h-64 rounded-xl border border-border-subtle bg-surface shadow-card" />
        </div>
      ) : data.received === 0 ? (
        <p data-testid="insights-empty" role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
          No se recibieron documentos en este período.
        </p>
      ) : (
        <>
          <section aria-label="Indicadores del período" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {kpisOf(data).map((k) => (
              <KpiCard key={k.id} kpi={k} />
            ))}
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card aria-labelledby="arconte-h-vol" className="lg:col-span-2">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-vol" className="font-display text-lg font-semibold tracking-tight">
                  Documentos recibidos
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  {data.granularity === 'week' ? 'Por semana' : 'Por día'}, en el período elegido
                </p>
              </header>
              <div className="p-6">
                <VolumeChart key={`${days}-${data.series.length}`} series={data.series} weekly={data.granularity === 'week'} />
              </div>
            </Card>
            <Card aria-labelledby="arconte-h-status">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-status" className="font-display text-lg font-semibold tracking-tight">
                  Por estado
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">Dónde está cada documento ahora</p>
              </header>
              <StatusDonut slices={data.byStatus} />
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card aria-labelledby="arconte-h-sup">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-sup" className="font-display text-lg font-semibold tracking-tight">
                  Proveedores con mayor monto
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Documentos aprobados y exportados{data.amountCurrency ? `, en ${data.amountCurrency}` : ''}
                </p>
              </header>
              {suppliers.length ? (
                <BarList bars={suppliers} label="Proveedores con mayor monto" />
              ) : (
                <p className="p-5 text-sm text-text-muted">Todavía no hay documentos aprobados con proveedor y total.</p>
              )}
            </Card>
            <Card aria-labelledby="arconte-h-src">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-src" className="font-display text-lg font-semibold tracking-tight">
                  Cómo llegaron
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">Canal de ingreso de cada documento</p>
              </header>
              <BarList bars={sources} label="Documentos por canal de ingreso" />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
