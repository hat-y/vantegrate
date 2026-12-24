'use client';

import { Plus, X } from 'lucide-react';
import { formatMoney, formatNumber, parseAmount, round2 } from '../lib/format';
import { sumLines, type LineDraft, type LineField } from '../lib/review';
import { Btn, FOCUS } from './ui';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import RecordSection, { SectionMessage } from '@/core/components/entity/RecordSection';

const CELL =
  'h-11 sm:h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-sm disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted';
const NUMERIC: LineField[] = ['quantity', 'unitPrice', 'vatRate', 'amount'];

const TITLE = 'Renglones';

type Row = LineDraft & { at: number };

/** The editable fields of a line; `wide` ones take a whole row of the phone card. */
const FIELDS: ReadonlyArray<{
  field: LineField;
  header: string;
  label: string;
  width?: number;
  extra?: string;
  wide?: boolean;
}> = [
  { field: 'code', header: 'Código', label: 'Código', width: 100, extra: 'font-mono text-[13px]', wide: true },
  { field: 'description', header: 'Descripción', label: 'Descripción', wide: true },
  { field: 'quantity', header: 'Cantidad', label: 'Cantidad', width: 96 },
  { field: 'unit', header: 'Unidad', label: 'Unidad', width: 96 },
  { field: 'unitPrice', header: 'Precio unit.', label: 'Precio unitario', width: 128 },
  { field: 'vatRate', header: 'IVA %', label: 'IVA %', width: 76 },
  { field: 'amount', header: 'Importe', label: 'Importe', width: 136, wide: true },
];

export default function LinesTab({
  lines,
  currency,
  locked,
  noAccess = false,
  readOnly = false,
  onChange,
}: {
  lines: LineDraft[];
  currency: string;
  locked: boolean;
  /** No `:read` on «Renglones»: the backend sent none, so there is nothing to show. */
  noAccess?: boolean;
  /** No grant to change «Renglones»: nothing to add or take out is offered. */
  readOnly?: boolean;
  onChange: (next: LineDraft[]) => void;
}) {
  const total = formatMoney(sumLines(lines), currency) || formatMoney(0, currency);

  const edit = (uid: number, field: LineField, text: string) => {
    onChange(
      lines.map((l) => {
        if (l.uid !== uid) return l;
        const next = { ...l, [field]: text };
        // Quantity × unit price completes the amount (it can still be corrected by hand).
        if (field === 'quantity' || field === 'unitPrice') {
          const q = parseAmount(next.quantity);
          const p = parseAmount(next.unitPrice);
          if (q !== null && p !== null) next.amount = formatNumber(round2(q * p), 2, 2);
        }
        return next;
      }),
    );
  };

  const tidy = (uid: number, field: LineField) => {
    if (!NUMERIC.includes(field)) return;
    onChange(
      lines.map((l) => {
        if (l.uid !== uid) return l;
        const n = parseAmount(l[field]);
        if (n === null) return l;
        const places = field === 'quantity' || field === 'unitPrice' ? 4 : 2;
        return { ...l, [field]: formatNumber(n, 2, places) };
      }),
    );
  };

  const add = () => {
    const uid = lines.reduce((m, l) => Math.max(m, l.uid), 0) + 1;
    onChange([
      ...lines,
      { uid, code: '', description: '', quantity: '1,00', unit: 'unidad', unitPrice: '0,00', vatRate: '21,00', amount: '0,00' },
    ]);
  };

  if (noAccess) {
    return (
      <RecordSection title={TITLE}>
        <SectionMessage title="Sin acceso a los renglones." />
      </RecordSection>
    );
  }

  const input = (l: Row, field: LineField, label: string, extra = '') => (
    <input
      type="text"
      value={l[field]}
      disabled={locked}
      aria-label={`${label}, renglón ${l.at}`}
      inputMode={NUMERIC.includes(field) ? 'decimal' : undefined}
      onChange={(ev) => edit(l.uid, field, ev.target.value)}
      onBlur={() => tidy(l.uid, field)}
      className={`${CELL} ${NUMERIC.includes(field) ? 'text-right tabular-nums' : ''} ${extra} ${FOCUS}`}
    />
  );
  const remove = (l: Row) => (
    <Btn
      variant="ghost"
      size="icon"
      disabled={locked}
      aria-label={`Quitar renglón ${l.at}`}
      title="Quitar renglón"
      onClick={() => onChange(lines.filter((x) => x.uid !== l.uid))}
    >
      <X className="size-3" aria-hidden="true" />
    </Btn>
  );
  const allColumns: DataTableColumn<Row>[] = [
    {
      key: 'at',
      header: 'Renglón',
      width: 92,
      cell: (l) => <span className="text-xs tabular-nums text-text-muted">Renglón {l.at}</span>,
    },
    ...FIELDS.map(
      ({ field, header, label, width, extra }): DataTableColumn<Row> => ({
        key: field,
        header,
        width,
        minWidth: width ?? 168,
        align: NUMERIC.includes(field) ? 'right' : 'left',
        cellClassName: 'py-2',
        cell: (l) => input(l, field, label, extra),
      }),
    ),
    {
      key: 'remove',
      header: 'Quitar',
      headerNode: <span className="sr-only">Quitar</span>,
      width: 60,
      cellClassName: 'py-2',
      cell: remove,
    },
  ];
  const columns = readOnly ? allColumns.filter((c) => c.key !== 'remove') : allColumns;
  const rows: Row[] = lines.map((l, i) => ({ ...l, at: i + 1 }));

  return (
    <RecordSection
      title={TITLE}
      count={lines.length}
      actions={
        readOnly ? undefined : (
          <Btn disabled={locked} onClick={add}>
            <Plus className="size-4" aria-hidden="true" />
            Agregar renglón
          </Btn>
        )
      }
    >
      {lines.length === 0 ? (
        <SectionMessage title="Arconte no leyó renglones en este documento." />
      ) : (
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(l) => String(l.uid)}
          ariaLabel="Renglones del documento"
          rowTestId={() => 'arconte-line'}
          renderMobileCard={(l) => (
            <div className="grid grid-cols-2 items-end gap-2">
              <span className="text-xs tabular-nums text-text-muted">Renglón {l.at}</span>
              <span className="justify-self-end">{readOnly ? null : remove(l)}</span>
              {FIELDS.map(({ field, label, extra, wide }) => (
                <div key={field} className={wide ? 'col-span-2' : undefined}>
                  <span aria-hidden="true" className="mb-1 block text-xs font-semibold text-text-muted">
                    {label}
                  </span>
                  {input(l, field, label, extra)}
                </div>
              ))}
            </div>
          )}
        />
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle bg-surface-alt/40 px-4 py-2.5">
        {readOnly ? null : (
          <span className="text-xs leading-4 text-text-muted">
            Cantidad × precio unitario completa el importe; podés corregirlo a mano.
          </span>
        )}
        <span className="ml-auto text-sm font-semibold tabular-nums">Suma: {total}</span>
      </div>
    </RecordSection>
  );
}
