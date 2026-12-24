import type { OrderCurrencyTotalDto } from '@vantegrate/api-types';
import { currencyWord, formatCents } from '@/core/lib/money';

/** The total of an order; an old one that mixes currencies has one per currency, never a sum. */
export default function OrderTotals({ totals }: { totals: OrderCurrencyTotalDto[] }) {
  const mixed = totals.length > 1;
  return (
    <div role="group" aria-label="Total del pedido" className="border-t border-border-subtle px-4 py-3 text-sm">
      <dl className="space-y-1">
        {totals.map((t) => (
          <div key={t.currency} className="flex justify-end gap-3">
            <dt className="text-text-muted">{mixed ? `Total en ${currencyWord(t.currency)}` : 'Total'}</dt>
            <dd className="min-w-32 text-right font-bold tabular-nums text-text-main">
              {formatCents(t.totalCents, t.currency)}
            </dd>
          </div>
        ))}
      </dl>
      {mixed ? (
        <p className="mt-1 text-right text-text-muted">
          Este pedido mezcla monedas: cada total va por separado y no se suman.
        </p>
      ) : null}
    </div>
  );
}
