'use client';

/** The notice of a draft that asks for more than there is. */

import type { OrderLineDto } from '@vantegrate/api-types';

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
  if (data.status !== 'borrador' || data.stockShort !== true) return null;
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
