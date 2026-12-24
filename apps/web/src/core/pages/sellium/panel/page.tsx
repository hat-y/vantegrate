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
  Package,
  RefreshCw,
  TrendingDown,
  Users,
} from 'lucide-react';
import type { SelliumPanelDto } from '@vantegrate/api-types';
import EmptyState from '@/core/components/ui/EmptyState';
import MetricCard from '@/core/components/ui/MetricCard';
import PageHeader from '@/core/components/ui/PageHeader';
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
const LOW_STOCK = '/sellium/products?lowStock=1';

const SECTION_TITLE = 'font-display text-xl font-semibold text-text-main';
const CARD_LINK =
  'inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-9';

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
      <div className="grid grid-cols-2 gap-3 @[960px]/workspace:grid-cols-4">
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
      <PageHeader
        title="Panel de Sellium"
        description="Resumen operativo en tiempo real de conversaciones, pedidos y stock."
        actions={
          <>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex min-h-11 items-center gap-1.5 sm:min-h-9 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text-main transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Actualizar</span>
          </button>
          {data?.chat ? (
            <Link
              href={CHAT}
              className="hidden min-h-11 sm:min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-sm font-semibold text-surface transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary @[520px]/workspace:inline-flex"
            >
              <span>Ir a Consola</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          ) : null}
          </>
        }
      />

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
              className="min-h-11 rounded-lg border border-border-strong bg-surface px-3 py-2 sm:min-h-9 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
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
          <div className="grid grid-cols-2 gap-3 @[960px]/workspace:grid-cols-4">
            {chat ? (
              <>
                <MetricCard
                  label="Necesitan una persona"
                  value={fmt(chat.needsHuman)}
                  quiet={chat.needsHuman === 0}
                  href={`${CHAT}?view=needs`}
                  hint="Conversaciones derivadas"
                  action="Ver"
                  tone="bad"
                  icon={AlertCircle}
                />
                <MetricCard
                  label="Sin asignar"
                  value={fmt(chat.unassigned)}
                  quiet={chat.unassigned === 0}
                  href={`${CHAT}?view=unassigned`}
                  hint="Esperando agente o dueño"
                  action="Ver"
                  icon={Inbox}
                />
              </>
            ) : null}
            {has(ordersToConfirm) ? (
              <MetricCard
                label="Pedidos por confirmar"
                value={fmt(ordersToConfirm)}
                quiet={ordersToConfirm === 0}
                href="/sellium/orders?filter[status]=borrador"
                hint="Pendientes de revisión"
                action="Ver pedidos"
                tone="warn"
                icon={ClipboardCheck}
              />
            ) : null}
            {lowStockProducts ? (
              <MetricCard
                label="Productos con stock bajo"
                value={fmt(lowStockProducts.count)}
                quiet={lowStockProducts.count === 0}
                href={LOW_STOCK}
                hint="Debajo del mínimo"
                action="Ver catálogo"
                tone="bad"
                icon={TrendingDown}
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
                  <h2 className={SECTION_TITLE}>Conversaciones</h2>
                  <p className="text-xs text-text-muted">Colas activas en Consola</p>
                </div>
                <Link
                  href={CHAT}
                  className={CARD_LINK}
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
                  <h2 className={SECTION_TITLE}>Productos con stock bajo</h2>
                  <p className="text-xs text-text-muted">Primeros 5 artículos debajo del mínimo</p>
                </div>
                <Link href={LOW_STOCK} className={CARD_LINK}>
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
          <div className="grid grid-cols-2 gap-3">
            {has(customersTotal) ? (
              <MetricCard
                label="Clientes"
                value={fmt(customersTotal)}
                href="/sellium/customers"
                hint="Total registrados en Sellium"
                icon={Users}
              />
            ) : null}
            {has(productsActive) ? (
              <MetricCard
                label="Productos activos"
                value={fmt(productsActive)}
                href="/sellium/products"
                hint="Disponibles para pedidos y catálogo"
                icon={Package}
              />
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
