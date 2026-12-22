'use client';

/**
 * SelliumPanelPage — registry key for the Sellium "Panel" tab (S8/S11).
 *
 * Shows the real figures of `GET /api/v1/sellium/panel` (through the BFF
 * `/api/sellium/panel`). A section the backend answers `null` for (not
 * licensed or not readable by the caller) is not rendered; nothing is invented.
 */

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  ChevronRight,
  ClipboardCheck,
  Inbox,
  RefreshCw,
  TrendingDown,
  type LucideIcon,
} from 'lucide-react';
import type { SelliumPanelDto } from '@vantegrate/api-types';
import EmptyState from '@/core/components/ui/EmptyState';
import { SafeError, userMessage } from '@/core/lib/errors/userError';

const numberFormat = new Intl.NumberFormat('es-AR');
const fmt = (n: number): string => numberFormat.format(n);

class PanelError extends SafeError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function fetchPanel(): Promise<SelliumPanelDto> {
  let res: Response;
  try {
    res = await fetch('/api/sellium/panel', { headers: { Accept: 'application/json' } });
  } catch {
    throw new PanelError('No se pudo contactar al servidor.', 0);
  }
  if (res.status === 403) {
    throw new PanelError('Tu empresa no tiene habilitado ningún módulo de Sellium.', 403);
  }
  if (!res.ok) throw new PanelError('No pudimos cargar el panel.', res.status);
  return (await res.json()) as SelliumPanelDto;
}

const CHAT = '/sellium/chat-console';

type PriorityTone = 'danger' | 'primary' | 'warning';

const TONE_CLASSES: Record<PriorityTone, { active: string; muted: string }> = {
  danger: {
    active: 'bg-status-danger/10 text-status-danger',
    muted: 'bg-surface-alt text-text-muted',
  },
  primary: {
    active: 'bg-primary-soft text-primary',
    muted: 'bg-surface-alt text-text-muted',
  },
  warning: {
    active: 'bg-status-warning/15 text-status-warning',
    muted: 'bg-surface-alt text-text-muted',
  },
};

function PriorityCard({
  title,
  value,
  href,
  footLabel,
  ctaLabel,
  tone,
  Icon,
}: {
  title: string;
  value: number;
  href: string;
  footLabel: string;
  ctaLabel: string;
  tone: PriorityTone;
  Icon: LucideIcon;
}) {
  const quiet = value === 0;
  const iconClass = quiet ? TONE_CLASSES[tone].muted : TONE_CLASSES[tone].active;

  return (
    <Link
      href={href}
      className="group flex flex-col justify-between gap-3 rounded-xl border border-border-subtle bg-surface p-4 shadow-card transition-all hover:-translate-y-0.5 hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="text-sm font-semibold leading-snug text-text-muted">{title}</span>
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${iconClass}`}
          aria-hidden="true"
        >
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <span
        className={`text-3xl font-bold leading-none tracking-tight tabular-nums ${quiet ? 'text-text-muted' : 'text-text-main'}`}
      >
        {fmt(value)}
      </span>
      <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5 text-xs">
        <span className="text-text-muted">{footLabel}</span>
        <span className="inline-flex items-center gap-1 font-semibold text-primary group-hover:underline">
          {ctaLabel}
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </div>
    </Link>
  );
}

function isAllZero(p: SelliumPanelDto): boolean {
  const nums = [
    p.chat?.unassigned,
    p.chat?.needsHuman,
    p.chat?.unread,
    p.chat?.open,
    p.chat?.mine,
    p.ordersToConfirm,
    p.lowStockProducts?.count,
    p.customersTotal,
    p.productsActive,
  ].filter((n): n is number => typeof n === 'number');
  return nums.every((n) => n === 0);
}

function PanelSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-5">
      <span className="sr-only">Cargando el panel…</span>
      <div className="grid grid-cols-1 gap-3.5 @[520px]/workspace:grid-cols-2 @[960px]/workspace:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            aria-hidden="true"
            className="h-36 animate-pulse rounded-xl border border-border-subtle bg-surface p-4 shadow-card"
          />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 @[760px]/workspace:grid-cols-2">
        {[0, 1].map((idx) => (
          <div
            key={idx}
            aria-hidden="true"
            className="h-60 animate-pulse rounded-xl border border-border-subtle bg-surface p-4 shadow-card"
          />
        ))}
      </div>
    </div>
  );
}

export default function SelliumPanelPage() {
  const { data, error, isPending, refetch, isFetching } = useQuery<SelliumPanelDto, PanelError>({
    queryKey: ['sellium-panel'],
    queryFn: fetchPanel,
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3 @[520px]/workspace:items-end">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-text-main">Panel de Sellium</h1>
          <p className="mt-1 text-sm text-text-muted">
            Resumen operativo en tiempo real de conversaciones, pedidos y stock.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text-main transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Actualizar</span>
          </button>
          {data?.chat ? (
            <Link
              href={CHAT}
              className="hidden min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-sm font-semibold text-surface transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary @[520px]/workspace:inline-flex"
            >
              <span>Ir a Consola</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      </header>

      {isPending ? (
        <PanelSkeleton />
      ) : error && !data ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-status-danger/30 bg-surface p-4 shadow-card"
        >
          <p className="text-sm text-status-danger">{userMessage(error, 'No pudimos cargar el panel.')}</p>
          {error.status !== 403 ? (
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
            >
              Reintentar
            </button>
          ) : null}
        </div>
      ) : data ? (
        <>
          {error ? (
            <p role="alert" className="text-sm text-status-danger">
              No pudimos actualizar el panel: se muestran los últimos datos.
            </p>
          ) : null}
          <PanelBody panel={data} />
        </>
      ) : null}
    </div>
  );
}

function PanelBody({ panel }: { panel: SelliumPanelDto }) {
  const { chat, ordersToConfirm, lowStockProducts, customersTotal, productsActive } = panel;
  const has = (v: unknown): v is number => v !== null && v !== undefined;

  if (![chat, ordersToConfirm, lowStockProducts, customersTotal, productsActive].some((v) => v !== null && v !== undefined)) {
    return (
      <EmptyState
        title="No hay datos para mostrar"
        description="Tu usuario no tiene acceso a las secciones del panel."
      />
    );
  }
  if (isAllZero(panel)) {
    return (
      <EmptyState
        title="Todo al día"
        description="No hay conversaciones, pedidos ni productos que necesiten tu atención."
      />
    );
  }

  const showPriority = Boolean(chat || has(ordersToConfirm) || lowStockProducts);
  const showSplit = Boolean(chat || lowStockProducts);
  const showCatalog = has(customersTotal) || has(productsActive);

  const queues = chat
    ? [
        {
          label: 'Necesitan una persona',
          desc: 'Derivadas desde el asistente',
          value: chat.needsHuman,
          href: `${CHAT}?view=needs`,
          dotClass: 'bg-status-danger',
          pillClass: chat.needsHuman > 0 ? 'bg-status-warning/20 text-text-main' : 'bg-surface-alt text-text-muted',
        },
        {
          label: 'No leídas',
          desc: 'Mensajes nuevos sin respuesta',
          value: chat.unread,
          href: `${CHAT}?view=unread`,
          dotClass: 'bg-status-warning',
          pillClass: 'bg-surface-alt text-text-main',
        },
        {
          label: 'Sin asignar',
          desc: 'Pendientes de tomar',
          value: chat.unassigned,
          href: `${CHAT}?view=unassigned`,
          dotClass: 'bg-primary',
          pillClass: 'bg-surface-alt text-text-main',
        },
        {
          label: 'Abiertas',
          desc: 'Total en curso',
          value: chat.open,
          href: `${CHAT}?view=open`,
          dotClass: 'bg-status-success',
          pillClass: 'bg-surface-alt text-text-main',
        },
        {
          label: 'Asignadas a mí',
          desc: 'Conversaciones tuyas activas',
          value: chat.mine,
          href: `${CHAT}?view=mine`,
          dotClass: 'bg-text-muted',
          pillClass: 'bg-surface-alt text-text-main',
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {showPriority ? (
        <section aria-label="Atención prioritaria" className="space-y-2.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
            Atención prioritaria
          </h2>
          <div className="grid grid-cols-1 gap-3.5 @[520px]/workspace:grid-cols-2 @[960px]/workspace:grid-cols-4">
            {chat ? (
              <>
                <PriorityCard
                  title="Necesitan una persona"
                  value={chat.needsHuman}
                  href={`${CHAT}?view=needs`}
                  footLabel="Conversaciones derivadas"
                  ctaLabel="Ver"
                  tone="danger"
                  Icon={AlertCircle}
                />
                <PriorityCard
                  title="Sin asignar"
                  value={chat.unassigned}
                  href={`${CHAT}?view=unassigned`}
                  footLabel="Esperando agente o dueño"
                  ctaLabel="Ver"
                  tone="primary"
                  Icon={Inbox}
                />
              </>
            ) : null}
            {has(ordersToConfirm) ? (
              <PriorityCard
                title="Pedidos por confirmar"
                value={ordersToConfirm}
                href="/sellium/orders"
                footLabel="Pendientes de revisión"
                ctaLabel="Ver pedidos"
                tone="warning"
                Icon={ClipboardCheck}
              />
            ) : null}
            {lowStockProducts ? (
              <PriorityCard
                title="Productos con stock bajo"
                value={lowStockProducts.count}
                href="/sellium/products"
                footLabel="Debajo del mínimo"
                ctaLabel="Ver catálogo"
                tone="danger"
                Icon={TrendingDown}
              />
            ) : null}
          </div>
        </section>
      ) : null}

      {showSplit ? (
        <div className="grid grid-cols-1 items-start gap-4 @[760px]/workspace:grid-cols-2">
          {chat ? (
            <section
              aria-label="Conversaciones"
              className="overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3.5">
                <div>
                  <h2 className="text-base font-bold text-text-main">Conversaciones</h2>
                  <p className="text-xs text-text-muted">Colas activas en Consola</p>
                </div>
                <Link
                  href={CHAT}
                  className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                >
                  Abrir consola
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
              <ul className="space-y-0.5 p-2">
                {queues.map((row) => (
                  <li key={row.label}>
                    <Link
                      href={row.href}
                      className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${row.dotClass}`} aria-hidden="true" />
                        <div className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-text-main">
                            {row.label}
                          </span>
                          <span className="block truncate text-xs text-text-muted">{row.desc}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`min-w-8 rounded-full px-2.5 py-0.5 text-center text-xs font-bold tabular-nums ${row.pillClass}`}
                        >
                          {fmt(row.value)}
                        </span>
                        <ChevronRight className="h-4 w-4 text-text-muted" aria-hidden="true" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {lowStockProducts ? (
            <section
              aria-label="Stock bajo"
              className="overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3.5">
                <div>
                  <h2 className="text-base font-bold text-text-main">Productos con stock bajo</h2>
                  <p className="text-xs text-text-muted">Primeros 5 artículos debajo del mínimo</p>
                </div>
                <Link
                  href="/sellium/products"
                  className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                >
                  Ver todos
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
              {lowStockProducts.items.length > 0 ? (
                <ul className="divide-y divide-border-subtle px-4 py-1.5">
                  {lowStockProducts.items.slice(0, 5).map((item) => {
                    const outOfStock = item.available <= 0;
                    const pct = outOfStock
                      ? 6
                      : Math.max(8, Math.min(100, Math.round((item.available / Math.max(item.minimum, 1)) * 100)));
                    return (
                      <li key={item.id} className="py-3">
                        <div className="mb-1.5 flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate text-sm font-semibold text-text-main">
                            {item.name}
                          </span>
                          <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-status-danger">
                            Disponible {fmt(item.available)} · Mínimo {fmt(item.minimum)}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-surface-alt" aria-hidden="true">
                          <div
                            className={`h-full rounded-full ${outOfStock ? 'bg-status-danger' : 'bg-status-warning'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="px-4 py-6 text-sm text-text-muted">
                  No hay productos debajo del mínimo.
                </p>
              )}
            </section>
          ) : null}
        </div>
      ) : null}

      {showCatalog ? (
        <section aria-label="Catálogo y cartera" className="space-y-2.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
            Catálogo y cartera
          </h2>
          <div className="grid grid-cols-1 gap-3.5 @[520px]/workspace:grid-cols-2">
            {has(customersTotal) ? (
              <Link
                href="/sellium/customers"
                className="group flex items-center justify-between gap-4 rounded-xl border border-border-subtle bg-surface px-4 py-4 shadow-card transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <div>
                  <span className="block text-sm font-bold text-text-main">Clientes</span>
                  <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-text-muted group-hover:text-primary">
                    Total registrados en Sellium
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </div>
                <span className="text-2xl font-bold tabular-nums text-text-main">
                  {fmt(customersTotal)}
                </span>
              </Link>
            ) : null}
            {has(productsActive) ? (
              <Link
                href="/sellium/products"
                className="group flex items-center justify-between gap-4 rounded-xl border border-border-subtle bg-surface px-4 py-4 shadow-card transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <div>
                  <span className="block text-sm font-bold text-text-main">Productos activos</span>
                  <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-text-muted group-hover:text-primary">
                    Disponibles para pedidos y catálogo
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </div>
                <span className="text-2xl font-bold tabular-nums text-text-main">
                  {fmt(productsActive)}
                </span>
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
