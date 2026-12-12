'use client';

/**
 * Precios de compra: the priced lines of approved and exported documents in the period.
 * A custom from/to narrows that period in the browser. An empty period and a failed request
 * stay empty and failed.
 */

import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { arconteDocuments } from '../lib/client';
import type { ArcontePurchasePrice } from '../lib/contract';
import { formatMoney, formatNumber, isoToDmy } from '../lib/format';
import { Btn, FOCUS } from './ui';

const TH = 'px-3 py-3 text-left text-xs font-semibold uppercase leading-4 tracking-wider whitespace-nowrap';
const TD = 'px-3 py-3 align-middle border-t border-border-subtle whitespace-nowrap';

function inRange(line: ArcontePurchasePrice, from: string, to: string): boolean {
  const day = line.issueDate ?? '';
  if (!day) return !from && !to;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

export default function PurchasePricesPanel({
  days,
  from = '',
  to = '',
}: {
  days: number;
  from?: string;
  to?: string;
}) {
  const [needle, setNeedle] = useState('');
  const query = useQuery({
    queryKey: ['arconte', 'purchase-prices', days],
    queryFn: ({ signal }) => arconteDocuments.purchasePrices(days, signal),
    placeholderData: keepPreviousData,
  });

  const lines = useMemo(() => {
    const all = query.data?.lines ?? [];
    const q = needle.trim().toLowerCase();
    return all.filter((line) => {
      if (!inRange(line, from, to)) return false;
      if (!q) return true;
      const hay = `${line.description} ${line.supplierName ?? ''} ${line.code}`.toLowerCase();
      return hay.includes(q);
    });
  }, [query.data, from, to, needle]);

  if (query.isError && !query.data) {
    return (
      <div role="alert" className="rounded-xl bg-status-danger-soft p-5 text-sm text-status-danger">
        <p>{query.error instanceof Error ? query.error.message : 'No se pudieron cargar los precios.'}</p>
        <Btn className="mt-3" onClick={() => void query.refetch()}>
          Reintentar
        </Btn>
      </div>
    );
  }

  if (!query.data) {
    return (
      <p role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
        Cargando precios…
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-muted">
          {lines.length === 0
            ? 'Todavía no hay precios de compra en este período.'
            : `${lines.length} ${lines.length === 1 ? 'renglón' : 'renglones'} de comprobantes aprobados o exportados.`}
        </p>
        <input
          type="search"
          value={needle}
          aria-label="Buscar artículo o proveedor"
          placeholder="Artículo o proveedor"
          onChange={(ev) => setNeedle(ev.target.value)}
          className={`h-9 w-64 max-w-full rounded-md border border-border-strong bg-surface px-2.5 text-sm ${FOCUS}`}
        />
      </div>
      {lines.length === 0 ? (
        <p data-testid="prices-empty" role="status" className="min-h-48 px-4 py-12 text-center text-sm text-text-muted">
          {query.data.lines.length === 0
            ? 'Cuando apruebes un comprobante con renglones y precio, aparecen acá.'
            : 'Ningún renglón coincide con la búsqueda o el rango.'}
        </p>
      ) : (
        <div className="min-h-48 overflow-x-auto rounded-xl bg-surface shadow-card">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="text-text-muted">
                <th className={TH}>Artículo</th>
                <th className={TH}>Proveedor</th>
                <th className={TH}>Comprobante</th>
                <th className={TH}>Fecha</th>
                <th className={`${TH} text-right`}>Cantidad</th>
                <th className={`${TH} text-right`}>Precio unitario</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => (
                <tr key={`${line.documentId}-${index}`} data-testid="price-line">
                  <td className={`${TD} font-medium`}>{line.description}</td>
                  <td className={TD}>{line.supplierName ?? '—'}</td>
                  <td className={`${TD} font-mono text-xs`}>{line.code}</td>
                  <td className={TD}>{line.issueDate ? isoToDmy(line.issueDate) : '—'}</td>
                  <td className={`${TD} text-right tabular-nums`}>
                    {formatNumber(line.quantity, 0, 2)}
                    {line.unit ? ` ${line.unit}` : ''}
                  </td>
                  <td className={`${TD} text-right tabular-nums`}>{formatMoney(line.unitPrice, line.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
