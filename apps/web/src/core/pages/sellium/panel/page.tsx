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
import type { ReactNode } from 'react';
import type { SelliumPanelDto } from '@vantegrate/api-types';
import EmptyState from '@/core/components/ui/EmptyState';

const numberFormat = new Intl.NumberFormat('es-AR');
const fmt = (n: number): string => numberFormat.format(n);

class PanelError extends Error {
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

function Card({
  title,
  value,
  href,
  hint,
  children,
}: {
  title: string;
  value: number;
  href: string;
  hint?: string;
  children?: ReactNode;
}) {
  const quiet = value === 0;
  return (
    <div className="bg-surface border border-border-subtle rounded-lg p-4 shadow-card flex flex-col gap-1">
      <Link
        href={href}
        className="text-sm font-medium text-text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
      >
        {title}
      </Link>
      <span
        className={`text-3xl font-bold tabular-nums ${quiet ? 'text-text-muted' : 'text-text-main'}`}
      >
        {fmt(value)}
      </span>
      {hint ? <span className="text-xs text-text-muted">{hint}</span> : null}
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-sm font-semibold text-text-main">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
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

export default function SelliumPanelPage() {
  const { data, error, isPending, refetch, isFetching } = useQuery<SelliumPanelDto, PanelError>({
    queryKey: ['sellium-panel'],
    queryFn: fetchPanel,
  });

  return (
    <div className="space-y-6 p-6">
      <h1 className="text-xl font-bold text-text-main">Panel</h1>
      {isPending ? (
        <div role="status" aria-busy="true" className="text-sm text-text-muted">
          Cargando el panel…
        </div>
      ) : error ? (
        <div
          role="alert"
          className="bg-surface border border-status-danger/30 rounded-lg p-4 flex items-center justify-between gap-4"
        >
          <p className="text-sm text-status-danger">{error.message}</p>
          {error.status !== 403 ? (
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="px-3 py-2 text-sm font-medium border border-border-subtle rounded-md hover:bg-primary-soft/50 disabled:opacity-50"
            >
              Reintentar
            </button>
          ) : null}
        </div>
      ) : (
        <PanelBody panel={data} />
      )}
    </div>
  );
}

function PanelBody({ panel }: { panel: SelliumPanelDto }) {
  const { chat, ordersToConfirm, lowStockProducts, customersTotal, productsActive } = panel;
  const has = (v: unknown) => v !== null && v !== undefined;
  if (![chat, ordersToConfirm, lowStockProducts, customersTotal, productsActive].some(has)) {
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
  return (
    <>
      {chat ? (
        <Section title="Conversaciones">
          <Card title="Conversaciones sin asignar" value={chat.unassigned} href={`${CHAT}?view=unassigned`} />
          <Card title="Necesitan una persona" value={chat.needsHuman} href={`${CHAT}?view=needs`} />
          <Card title="No leídas" value={chat.unread} href={`${CHAT}?view=unread`} />
          <Card title="Abiertas" value={chat.open} href={`${CHAT}?view=open`} />
          <Card title="Asignadas a mí" value={chat.mine} href={`${CHAT}?view=mine`} />
        </Section>
      ) : null}
      {has(ordersToConfirm) || lowStockProducts ? (
        <Section title="Para revisar">
          {has(ordersToConfirm) ? (
            <Card title="Pedidos por confirmar" value={ordersToConfirm!} href="/sellium/orders" />
          ) : null}
          {lowStockProducts ? (
            <Card title="Productos con stock bajo" value={lowStockProducts.count} href="/sellium/products">
              {lowStockProducts.items.length > 0 ? (
                <ul className="mt-2 space-y-1 text-sm">
                  {lowStockProducts.items.slice(0, 5).map((item) => (
                    <li key={item.id} className="flex justify-between gap-2">
                      <span className="text-text-main truncate">{item.name}</span>
                      <span className="text-text-muted tabular-nums whitespace-nowrap">
                        Disponible {fmt(item.available)} · Mínimo {fmt(item.minimum)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}
        </Section>
      ) : null}
      {has(customersTotal) || has(productsActive) ? (
        <Section title="Totales">
          {has(customersTotal) ? (
            <Card title="Clientes" value={customersTotal!} href="/sellium/customers" />
          ) : null}
          {has(productsActive) ? (
            <Card title="Productos activos" value={productsActive!} href="/sellium/products" />
          ) : null}
        </Section>
      ) : null}
    </>
  );
}
