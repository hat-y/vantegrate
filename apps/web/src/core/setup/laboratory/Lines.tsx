import React from 'react';
import type { ArconteDocumentLine } from '@vantegrate/api-types';
import { formatMoney, formatNumber } from '@/core/modules/arconte/lib/format';
import { NOT_READ } from './values';

/** The rest of what a line says: two lines can differ only in this. */
const lineDetail = (line: ArconteDocumentLine, currency: string | undefined) =>
  [
    line.code,
    line.unit,
    line.unitPrice ? `${formatMoney(line.unitPrice, currency)} cada uno` : null,
    line.vatRate ? `IVA ${formatNumber(line.vatRate, 0, 2)} %` : null,
  ]
    .filter(Boolean)
    .join(' · ');

export function Lines({ lines, currency }: { lines: ArconteDocumentLine[]; currency: string | undefined }) {
  if (lines.length === 0) return <p className="text-sm text-text-muted">No leyó renglones.</p>;
  return (
    <ul className="divide-y divide-border-subtle text-sm">
      {lines.map((line) => (
        <li key={line.lineNumber} className="flex items-baseline justify-between gap-4 py-2">
          <span className="min-w-0 break-words text-text-main">
            {line.quantity ? `${formatNumber(line.quantity, 0, 4)} × ` : ''}
            {line.description ?? 'Sin descripción'}
            {lineDetail(line, currency) ? (
              <span className="block text-text-muted">{lineDetail(line, currency)}</span>
            ) : null}
          </span>
          <span className="shrink-0 tabular-nums text-text-main">
            {line.amount ? formatMoney(line.amount, currency) : NOT_READ}
          </span>
        </li>
      ))}
    </ul>
  );
}
