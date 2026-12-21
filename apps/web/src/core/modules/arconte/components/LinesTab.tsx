'use client';

import { Plus, X } from 'lucide-react';
import { formatMoney, formatNumber, parseAmount, round2 } from '../lib/format';
import { sumLines, type LineDraft, type LineField } from '../lib/review';
import { Btn, Card, FOCUS } from './ui';

const CELL =
  'h-8 w-full rounded-lg border border-border-strong bg-surface px-2 text-sm disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted';
const TH = 'px-3 py-3 text-xs font-semibold uppercase leading-4 tracking-wider whitespace-nowrap overflow-hidden text-ellipsis';

const NUMERIC: LineField[] = ['quantity', 'unitPrice', 'vatRate', 'amount'];

export default function LinesTab({
  lines,
  currency,
  locked,
  noAccess = false,
  onChange,
}: {
  lines: LineDraft[];
  currency: string;
  locked: boolean;
  /** No `:read` on «Renglones»: the backend sent none, so there is nothing to show. */
  noAccess?: boolean;
  onChange: (next: LineDraft[]) => void;
}) {
  const total = formatMoney(sumLines(lines), currency || 'ARS') || formatMoney(0, currency || 'ARS');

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
      <Card aria-labelledby="arconte-lines-title">
        <div className="border-b border-border-subtle px-5 py-3">
          <h2 id="arconte-lines-title" className="font-display text-sm font-bold leading-5 tracking-tight">
            Renglones
          </h2>
        </div>
        <p className="px-5 py-6 text-text-muted">Sin acceso a los renglones.</p>
      </Card>
    );
  }

  return (
    <Card aria-labelledby="arconte-lines-title">
      <div className="flex min-h-[50px] items-center gap-2 border-b border-border-subtle px-5 py-3">
        <h2 id="arconte-lines-title" className="flex-1 font-display text-sm font-bold leading-5 tracking-tight">
          Renglones
        </h2>
        <span className="text-xs text-text-muted">Suma: {total}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1060px] table-fixed border-collapse text-left">
          <caption className="sr-only">Renglones del documento</caption>
          <colgroup>
            <col style={{ width: 92 }} />
            <col style={{ width: 120 }} />
            <col />
            <col style={{ width: 100 }} />
            <col style={{ width: 100 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 84 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 56 }} />
          </colgroup>
          <thead className="bg-surface-alt/60">
            <tr>
              <th scope="col" className={TH}>Renglón</th>
              <th scope="col" className={TH}>Código</th>
              <th scope="col" className={TH}>Descripción</th>
              <th scope="col" className={`${TH} text-right`}>Cantidad</th>
              <th scope="col" className={TH}>Unidad</th>
              <th scope="col" className={`${TH} text-right`}>Precio unit.</th>
              <th scope="col" className={`${TH} text-right`}>IVA %</th>
              <th scope="col" className={`${TH} text-right`}>Importe</th>
              <th scope="col" className={TH}>
                <span className="sr-only">Quitar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const cell = (field: LineField, label: string, extra = '') => (
                <input
                  type="text"
                  value={l[field]}
                  disabled={locked}
                  aria-label={`${label}, renglón ${i + 1}`}
                  inputMode={NUMERIC.includes(field) ? 'decimal' : undefined}
                  onChange={(ev) => edit(l.uid, field, ev.target.value)}
                  onBlur={() => tidy(l.uid, field)}
                  className={`${CELL} ${NUMERIC.includes(field) ? 'text-right tabular-nums' : ''} ${extra} ${FOCUS}`}
                />
              );
              return (
                <tr key={l.uid} data-testid="arconte-line">
                  <td className="border-t border-border-subtle px-3 py-2 text-xs tabular-nums text-text-muted">Renglón {i + 1}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('code', 'Código', 'font-mono text-[13px]')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('description', 'Descripción')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('quantity', 'Cantidad')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('unit', 'Unidad')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('unitPrice', 'Precio unitario')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('vatRate', 'IVA %')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">{cell('amount', 'Importe')}</td>
                  <td className="border-t border-border-subtle px-3 py-2">
                    <Btn
                      variant="ghost"
                      size="icon"
                      disabled={locked}
                      aria-label={`Quitar renglón ${i + 1}`}
                      title="Quitar renglón"
                      onClick={() => onChange(lines.filter((x) => x.uid !== l.uid))}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </Btn>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {lines.length === 0 ? (
        <p className="px-5 py-6 text-text-muted">Arconte no leyó renglones en este documento.</p>
      ) : null}
      <div className="flex items-center gap-3 border-t border-border-subtle px-5 py-3.5">
        <Btn disabled={locked} onClick={add}>
          <Plus className="size-4" aria-hidden="true" />
          Agregar renglón
        </Btn>
        <span className="text-xs leading-4 text-text-muted">
          Cantidad × precio unitario completa el importe; podés corregirlo a mano.
        </span>
        <span className="ml-auto font-semibold tabular-nums">Suma: {total}</span>
      </div>
    </Card>
  );
}
