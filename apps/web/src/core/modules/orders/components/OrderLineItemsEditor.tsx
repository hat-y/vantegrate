'use client';

/**
 * The products of a new order, in its window: one box adds them, and each line says its price,
 * what there is, its quantity and subtotal. Writes the JSON `items` hidden field that
 * buildSqlOrderCreateBody reads. A shortage is said, never refused here: the order may be saved.
 *
 * Lives outside `src/core/components/entity/` so the architectural guard cannot flag order UI as a
 * per-object leak in the generic boundary; `EntityExtension` mounts it.
 */

import { useState } from 'react';
import { X } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import LookupField from '@/core/components/forms/LookupField';
import { quantityProblem } from '@/core/components/forms/quantity';
import { useOptionalPermissions } from '@/core/components/entity/PermissionProvider';
import { searchedBy } from '@/core/lib/registry/lookupSearchWords';
import { useLookupOptions } from '@/core/components/forms/useLookupOptions';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import { currencyBlocked, formatCents, otherCurrencyReason } from '@/core/lib/money';
import type { FieldDefinition } from '@/core/types/customObjects';
import {
  newOrderLineDraft,
  parseOrderLinesFromRecord,
  type OrderLineDraft,
} from '@/core/lib/registry/useExcludedFields';

export { newOrderLineDraft, parseOrderLinesFromRecord, type OrderLineDraft };

const PRODUCT_LOOKUP_FIELD: FieldDefinition = {
  id: 'order-line-productId',
  objectId: 'sql:orders',
  apiName: 'productId',
  label: 'Producto',
  kind: 'lookup',
  required: true,
  isUnique: false,
  defaultValue: null,
  config: { targetObjectKey: 'Product' },
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
};

const STEP =
  'size-11 text-lg text-primary hover:bg-surface-alt disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:size-9';

/** − number +; the number may be typed and an emptied one goes back to what it was. */
function Stepper({ name, qty, disabled, onChange }: { name: string; qty: number; disabled: boolean; onChange: (next: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const problem = draft === null ? null : quantityProblem(draft);
  const set = (next: number) => {
    setDraft(null);
    onChange(next);
  };
  return (
    <span className="inline-flex flex-col gap-1">
    <span className="inline-flex overflow-hidden rounded-lg border border-border-field">
      <button type="button" className={STEP} disabled={disabled || qty <= 1} aria-label={`Quitar uno de ${name}`} onClick={() => set(qty - 1)}>
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label={`Cantidad de ${name}`}
        value={draft ?? String(qty)}
        disabled={disabled}
        aria-invalid={Boolean(problem) || undefined}
        data-problem={problem ?? undefined}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          if (text.trim() && !quantityProblem(text)) onChange(Number(text));
        }}
        onBlur={() => {
          if (!problem) setDraft(null);
        }}
        className="w-12 border-x border-border-subtle! bg-surface text-center tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        style={{ textAlign: 'center' }}
      />
      <button type="button" className={STEP} disabled={disabled} aria-label={`Agregar uno de ${name}`} onClick={() => set(qty + 1)}>
        +
      </button>
    </span>
    {problem ? (
      <span role="alert" className="max-w-40 whitespace-normal text-sm text-status-danger">
        {problem}
      </span>
    ) : null}
    </span>
  );
}

export interface OrderLineItemsEditorProps {
  lines: OrderLineDraft[];
  onChange: (next: OrderLineDraft[]) => void;
  lookupOptions?: LookupOption[];
  disabled?: boolean;
  /** What is wrong with one line; with no line of that key, with the products as a whole. */
  lineError?: { key: string; message: string; named?: boolean };
}

export default function OrderLineItemsEditor({
  lines,
  onChange,
  lookupOptions,
  disabled = false,
  lineError,
}: OrderLineItemsEditorProps) {
  // A product found by searching is not in `lookupOptions`: its facts come with the pick.
  const [picked, setPicked] = useState<Record<string, LookupOption>>({});
  const grants = useOptionalPermissions()?.grants;
  const loaded = useLookupOptions('Product', lookupOptions);
  const known = (productId: string) => picked[productId] ?? loaded.find((o) => o.value === productId);
  const chosen = lines.filter((line) => line.productId.trim());
  const currencyOf = (line: OrderLineDraft) => line.currency ?? known(line.productId)?.currency;
  const priceOf = (line: OrderLineDraft) => line.priceCents ?? known(line.productId)?.priceCents;
  const currencies = [...new Set(chosen.flatMap((line) => currencyOf(line) ?? []))];
  // Said only when there is something of another currency to be told about.
  const reason =
    chosen.length > 0 && loaded.some((o) => o.currency && !currencies.includes(o.currency))
      ? otherCurrencyReason(currencies)
      : undefined;
  // A total is said only when every price is known and they are of one currency.
  const total =
    chosen.length > 0 && currencies.length <= 1 && chosen.every((line) => priceOf(line) !== undefined)
      ? formatCents(chosen.reduce((sum, line) => sum + (priceOf(line) ?? 0) * line.qty, 0), currencies[0])
      : null;

  const update = (key: string, qty: number) =>
    onChange(chosen.map((line) => (line.key === key ? { ...line, qty } : line)));
  function add(productId: string) {
    if (!productId) return;
    const there = chosen.find((line) => line.productId === productId);
    if (there) update(there.key, there.qty + 1);
    else onChange([...chosen, newOrderLineDraft({ productId })]);
  }

  const nameOf = (line: OrderLineDraft) => known(line.productId)?.label ?? 'Producto';
  const money = (cents: number | undefined, line: OrderLineDraft) =>
    cents === undefined ? '—' : formatCents(cents, currencyOf(line));
  const about = (line: OrderLineDraft) => {
    const product = known(line.productId);
    const stock = product?.stock;
    const short = stock !== undefined && line.qty > stock;
    const facts = [
      product?.sku,
      stock === undefined ? undefined : short ? `Hay ${stock}, faltan ${line.qty - stock}` : `Hay ${stock}`,
    ].filter(Boolean);
    return (
      <div className="min-w-0 whitespace-normal text-base">
        <span className="block break-words font-semibold">{nameOf(line)}</span>
        {facts.length > 0 ? (
          <span className={`block text-sm ${short ? 'font-semibold text-status-danger' : 'text-text-muted'}`}>
            {facts.join(' · ')}
          </span>
        ) : null}
        {lineError?.key === line.key ? (
          <span role="alert" className="block text-sm text-status-danger">
            {lineError.named ? `${nameOf(line)} ${lineError.message}` : lineError.message}
          </span>
        ) : null}
      </div>
    );
  };
  const quantity = (line: OrderLineDraft) => (
    <Stepper name={nameOf(line)} qty={line.qty} disabled={disabled} onChange={(qty) => update(line.key, qty)} />
  );
  const subtotal = (line: OrderLineDraft) => {
    const price = priceOf(line);
    return money(price === undefined ? undefined : price * line.qty, line);
  };
  const remove = (line: OrderLineDraft) => (
    <button
      type="button"
      aria-label={`Sacar ${nameOf(line)}`}
      disabled={disabled}
      onClick={() => onChange(chosen.filter((other) => other.key !== line.key))}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-status-danger-soft hover:text-status-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:size-9"
    >
      <X className="size-5" aria-hidden="true" />
    </button>
  );
  const columns: DataTableColumn<OrderLineDraft>[] = [
    { key: 'product', header: 'Producto', minWidth: 180, rowHeader: true, cell: about },
    {
      key: 'price',
      header: 'Precio',
      width: 130,
      align: 'right',
      cell: (line) => <span className="text-base tabular-nums">{money(priceOf(line), line)}</span>,
    },
    { key: 'qty', header: 'Cantidad', width: 160, cell: quantity },
    {
      key: 'subtotal',
      header: 'Subtotal',
      width: 136,
      align: 'right',
      cell: (line) => <span className="text-base font-semibold tabular-nums">{subtotal(line)}</span>,
    },
    { key: 'remove', header: 'Sacar', headerNode: <span className="sr-only">Sacar</span>, width: 60, cell: remove },
  ];

  const payload = chosen.map((line) => ({ productId: line.productId.trim(), qty: line.qty }));
  const wholeError = lineError && !chosen.some((line) => line.key === lineError.key) ? lineError.message : undefined;

  return (
    <div className="space-y-1" data-testid="order-line-items-editor">
      <h3 className="font-display text-base font-semibold text-primary">Productos</h3>
      {reason ? <p className="max-w-[56ch] text-sm text-text-muted">{reason}</p> : null}
      <div className="overflow-hidden rounded-xl border border-border-subtle">
        {chosen.length > 0 ? (
          <DataTable
            rows={chosen}
            columns={columns}
            rowKey={(line) => line.key}
            rowTestId={(line) => `order-line-row-${chosen.indexOf(line)}`}
            ariaLabel="Productos"
            cardBreakpoint={520}
            renderMobileCard={(line) => (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  {about(line)}
                  {remove(line)}
                </div>
                <div className="flex items-center justify-between gap-3">
                  {quantity(line)}
                  <span className="font-semibold tabular-nums">{subtotal(line)}</span>
                </div>
              </div>
            )}
          />
        ) : null}
        <div className="flex flex-col gap-3 border-t border-border-subtle px-3 py-2 first:border-t-0 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <LookupField
              field={PRODUCT_LOOKUP_FIELD}
              value=""
              label="Agregar un producto"
              placeholder={`Agregar un producto por ${searchedBy('Product', grants)}`}
              options={lookupOptions}
              error={wholeError}
              detailOf={(o) => (o.priceCents === undefined ? undefined : formatCents(o.priceCents, o.currency))}
              isBlocked={(o) => currencyBlocked(o.currency, currencies)}
              onPick={(o) => setPicked((all) => ({ ...all, [o.value]: o }))}
              onChange={add}
            />
          </div>
          {total ? (
            <p className="flex justify-between gap-2 whitespace-nowrap text-base">
              Total
              <b className="text-primary tabular-nums" data-testid="order-lines-total">
                {total}
              </b>
            </p>
          ) : null}
        </div>
      </div>
      <input type="hidden" name="items" value={JSON.stringify(payload)} readOnly />
    </div>
  );
}
