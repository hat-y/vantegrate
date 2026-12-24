'use client';

/**
 * The notice of a draft that asks for more than there is, to who can do something about it:
 * confirm it or change its lines.
 */

import type { OrderLineDto } from '@vantegrate/api-types';
import { useOptionalPermissions } from '@/core/components/entity/PermissionProvider';
import { orderSteps } from '@/core/lib/registry/sqlOrderHelpers';

/** «pediste N y hay M» per product that is short, over all its lines. */
function shortProducts(lines: OrderLineDto[]): string[] {
  const asked = new Map<string, { line: OrderLineDto; qty: number }>();
  for (const line of lines) {
    const entry = asked.get(line.productId) ?? { line, qty: 0 };
    entry.qty += line.qty;
    asked.set(line.productId, entry);
  }
  return [...asked.values()]
    .filter(({ line, qty }) => line.productName && line.available !== undefined && qty > line.available)
    .map(({ line, qty }) => `${line.productName}: pediste ${qty} y hay ${line.available}.`);
}

export default function OrderShortage({ data }: { data: Record<string, unknown> }) {
  const edits = useOptionalPermissions()?.grants?.includes('orders:edit');
  if (data.status !== 'borrador' || data.stockShort !== true) return null;
  if (!edits && !orderSteps(data.steps).includes('confirm')) return null;
  const short = shortProducts(Array.isArray(data.items) ? (data.items as OrderLineDto[]) : []);
  return (
    <section
      aria-labelledby="order-shortage-title"
      className="rounded-xl border border-status-danger/30 bg-status-danger-soft px-4 py-3 text-sm text-text-main"
    >
      <h2 id="order-shortage-title" className="font-semibold text-status-danger">
        Falta stock para confirmar
      </h2>
      {short.length > 0 ? (
        <ul>
          {short.map((text) => (
            <li key={text} className="break-words">
              {text}
            </li>
          ))}
        </ul>
      ) : (
        <p>Algún producto no tiene stock suficiente.</p>
      )}
    </section>
  );
}
