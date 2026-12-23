'use client';

/**
 * Estadísticas (Arconte): what Arconte did with the documents of a period. Mirrors
 * design/arconte-os/03-insights.html with the real figures of `GET /api/v1/arconte/insights`:
 * range selector, Actualizar, KPI cards and the charts (volume, status, top suppliers, channels).
 * An empty period says so. A failed request offers a retry. Neither one is filled with sample data.
 */

import { userMessage } from '@/core/lib/errors/userError';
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
import MetricCard, { type MetricTone } from '@/core/components/ui/MetricCard';
import PageHeader from '@/core/components/ui/PageHeader';
import { arconteDocuments } from '../lib/client';
import type { ArconteInsights } from '../lib/contract';
import { NO_CURRENCY, formatMoney, formatNumber } from '../lib/format';
import { BarList, type BarItem } from '@/core/components/ui/BarList';
import { StatusDonut, VolumeChart, sourceLabel } from './InsightsCharts';
import { readInsightDays, useUrlPatch } from '../lib/urlState';
import { useArconteFieldAccess } from '../lib/fieldAccess';
import PermissionsUnavailable from './PermissionsUnavailable';
import NoAccess from './NoAccess';
import { Btn, Card, FOCUS } from './ui';

const RANGES = [
  { days: 30, label: '30 días' },
  { days: 60, label: '60 días' },
  { days: 90, label: '90 días' },
  { days: 365, label: '1 año' },
  { days: 0, label: 'Todo' },
] as const;

interface Kpi {
  id: string;
  label: string;
  value: string;
  /** The figure needs a field the person cannot read: «Sin acceso» instead of the value. */
  noAccess?: boolean;
  hint: string;
  icon: LucideIcon;
  tone: MetricTone;
}

function kpisOf(d: ArconteInsights, amountHidden: boolean): Kpi[] {
  const int = (n: number) => formatNumber(n, 0, 0);
  const share = d.read > 0 ? `${Math.round((d.untouched / d.read) * 100)}%` : '—';
  const mainTotal = d.totals[0]?.total ?? 0;
  const otherCurrencies = d.totals.some((t) => t.key !== d.amountCurrency && t.key !== NO_CURRENCY);
  const apart = d.amountCurrency === NO_CURRENCY ? undefined : d.totals.find((t) => t.key === NO_CURRENCY);
  const apartHint = apart
    ? ` · ${NO_CURRENCY}: ${formatNumber(apart.amount)} en ${int(apart.total)} ${apart.total === 1 ? 'documento' : 'documentos'}`
    : '';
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
      noAccess: amountHidden,
      label: 'Monto procesado',
      value: d.amountCurrency ? formatMoney(Number(d.amountProcessed), d.amountCurrency).replace(/,\d\d(?= ·|$)/, '') : '—',
      hint: d.amountCurrency
        ? `En ${int(mainTotal)} documentos aprobados o exportados${otherCurrencies ? ' (más otras monedas)' : ''}${apartHint}`
        : 'Todavía no hay documentos aprobados',
      icon: Banknote,
      tone: 'ok',
    },
  ];
}

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function InsightsPage() {
  const { sp, replace } = useUrlPatch();
  const days = readInsightDays(sp.get('days'));
  const insightDays = days > 0 ? days : 365;

  function setDays(next: number) {
    replace((p) => {
      if (next === 30) p.delete('days');
      else p.set('days', String(next));
      p.delete('from');
      p.delete('to');
      p.delete('view');
    });
  }

  const query = useQuery({
    queryKey: ['arconte', 'insights', insightDays],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => arconteDocuments.insights(insightDays, signal),
  });
  const data = query.data;
  // The amounts need totalAmount and currency; the supplier ranking also needs supplierName.
  const { access, loading: accessLoading, unavailable } = useArconteFieldAccess();
  const amountHidden = !accessLoading && !(access.canRead('totalAmount') && access.canRead('currency'));
  const suppliersHidden = amountHidden || (!accessLoading && !access.canRead('supplierName'));

  const suppliers: BarItem[] =
    data?.topSuppliers.map((s) => ({
      key: s.key,
      label: s.key,
      value: Number(s.amount ?? 0),
      detail: `${formatNumber(s.total, 0, 0)} doc.`,
      amount: formatNumber(s.amount),
    })) ?? [];
  const sourceTotal = data?.bySource.reduce((sum, s) => sum + s.total, 0) ?? 0;
  const sources: BarItem[] =
    data?.bySource.map((s) => ({
      key: s.key,
      label: sourceLabel(s.key),
      value: s.total,
      detail: `${formatNumber(s.total, 0, 0)} · ${sourceTotal ? Math.round((s.total / sourceTotal) * 100) : 0}%`,
    })) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Estadísticas"
        description="Qué hizo Arconte con los documentos recibidos."
        actions={
          <>
          {data ? (
            <span role="status" className="text-xs text-text-muted">
              Actualizado {clock(query.dataUpdatedAt)}
            </span>
          ) : null}
          <Btn className="max-sm:min-h-11" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className={`size-4 ${query.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
            Actualizar
          </Btn>
          <div
            role="group"
            aria-label="Período de recepción"
            className="grid w-full grid-cols-5 gap-0.5 rounded-lg border border-border-subtle bg-surface-alt p-0.5 sm:flex sm:w-auto"
          >
            {RANGES.map((r) => (
              <button
                key={r.days}
                type="button"
                aria-pressed={days === r.days}
                onClick={() => setDays(r.days)}
                className={[
                  'min-h-11 whitespace-nowrap rounded-md px-1 text-xs font-semibold sm:min-h-[1.875rem] sm:px-3',
                  FOCUS,
                  days === r.days ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text-main',
                ].join(' ')}
              >
                {r.label}
              </button>
            ))}
          </div>
          </>
        }
      />

      {unavailable ? <PermissionsUnavailable /> : null}

      {query.isError && data ? (
        <p role="alert" className="text-sm text-status-danger">
          No se pudieron actualizar las estadísticas: se muestran los últimos datos.
        </p>
      ) : null}

      {query.isError && !data ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger"
        >
          <p>{userMessage(query.error, 'No se pudieron cargar las estadísticas.')}</p>
          <Btn className="mt-3 max-sm:min-h-11" onClick={() => void query.refetch()}>
            Reintentar
          </Btn>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Cargando estadísticas" className="space-y-6">
          <p className="sr-only">Cargando estadísticas…</p>
          <div className="grid grid-cols-2 gap-3 @[980px]/workspace:grid-cols-4">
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
          <section
            aria-label="Indicadores del período"
            className="grid grid-cols-2 gap-3 @[980px]/workspace:grid-cols-4"
          >
            {kpisOf(data, amountHidden).map((k) => (
              <MetricCard
                key={k.id}
                testId={`kpi-${k.id}`}
                label={k.label}
                value={k.noAccess ? <NoAccess unknown={unavailable} /> : k.value}
                hint={k.noAccess ? undefined : k.hint}
                icon={k.icon}
                tone={k.tone}
              />
            ))}
          </section>

          <div className="grid grid-cols-1 gap-6 @[820px]/workspace:grid-cols-3">
            <Card aria-labelledby="arconte-h-vol" className="@[820px]/workspace:col-span-2">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-vol" className="font-display text-xl font-semibold text-text-main">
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
                <h2 id="arconte-h-status" className="font-display text-xl font-semibold text-text-main">
                  Por estado
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">Dónde está cada documento ahora</p>
              </header>
              <StatusDonut slices={data.byStatus} />
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 @[720px]/workspace:grid-cols-2">
            <Card aria-labelledby="arconte-h-sup">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-sup" className="font-display text-xl font-semibold text-text-main">
                  Proveedores con mayor monto
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Documentos aprobados y exportados
                  {data.amountCurrency ? `, ${data.amountCurrency === NO_CURRENCY ? 'sin moneda' : `en ${data.amountCurrency}`}` : ''}
                </p>
              </header>
              {suppliersHidden ? (
                <p className="p-5 text-sm">
                  <NoAccess unknown={unavailable} />
                </p>
              ) : suppliers.length ? (
                <BarList bars={suppliers} label="Proveedores con mayor monto" />
              ) : (
                <p className="p-5 text-sm text-text-muted">Todavía no hay documentos aprobados con proveedor y total.</p>
              )}
            </Card>
            <Card aria-labelledby="arconte-h-src">
              <header className="border-b border-border-subtle p-5">
                <h2 id="arconte-h-src" className="font-display text-xl font-semibold text-text-main">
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
