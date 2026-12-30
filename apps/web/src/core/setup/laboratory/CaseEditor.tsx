'use client';

import React, { useEffect, useId } from 'react';
import type { LabFiscalCodeDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatNumber, maskDate, parseAmount } from '@/core/modules/arconte/lib/format';
import type { LineDraft, LineField } from '@/core/modules/arconte/lib/review';
import {
  SetupSection,
  SwitchRow,
  setupBtn,
  setupInput,
} from '@/core/setup/components/ui';
import type { CaseDraft } from './caseDraft';
import { AMOUNTS, DATA_FIELDS, DATES, disagrees, formatValue, NOT_READ, warningOf } from './values';

const same = (value: string) => ({ value, label: value });
const OPTIONS: Record<string, { value: string; label: string }[]> = {
  documentType: Object.entries(DOCUMENT_TYPE_LABEL).map(([value, label]) => ({ value, label })),
  letter: ['A', 'B', 'C', 'E', 'M'].map(same),
  currency: ['ARS', 'USD'].map(same),
  supplierForeign: [
    { value: 'true', label: 'Sí' },
    { value: 'false', label: 'No' },
  ],
};

/** The control of a datum, named after it, with what there is to say about what it holds. */
function Answer({ field, label, draft, disabled }: { field: string; label: string; draft: CaseDraft; disabled: boolean }) {
  const id = useId();
  const value = draft.text(field);
  const note = draft.corrected(field) ? 'Corregido' : undefined;
  const warning = warningOf(field, value, draft.text('supplierForeign') === 'true');
  const error = draft.errors[`/fields/${field}`] || undefined;
  const options = OPTIONS[field];
  const aria = {
    'aria-label': label,
    'aria-describedby':
      [note ? `${id}-hint` : '', warning ? `${id}-warning` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') ||
      undefined,
    'aria-invalid': Boolean(error),
  };
  return (
    <div className="space-y-1">
      {options ? (
        <select
          {...aria}
          className={setupInput}
          value={value}
          disabled={disabled}
          onChange={(e) => draft.setField(field, e.target.value)}
        >
          <option value="">—</option>
          {/* A value nobody listed stays as it is. */}
          {value && !options.some((o) => o.value === value) ? <option value={value}>{value}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...aria}
          type="text"
          className={setupInput}
          value={value}
          disabled={disabled}
          autoComplete="off"
          placeholder={DATES.includes(field) ? 'dd/mm/aaaa' : undefined}
          inputMode={AMOUNTS.includes(field) ? 'decimal' : DATES.includes(field) ? 'numeric' : undefined}
          onChange={(e) => draft.setField(field, DATES.includes(field) ? maskDate(e.target.value) : e.target.value)}
          onBlur={() => {
            const amount = AMOUNTS.includes(field) ? parseAmount(value) : null;
            if (amount !== null && formatNumber(amount, 2, 2) !== value) draft.setField(field, formatNumber(amount, 2, 2));
          }}
        />
      )}
      {note ? (
        <p id={`${id}-hint`} className="text-sm text-text-muted">
          {note}
        </p>
      ) : null}
      {warning ? (
        <p id={`${id}-warning`} className="text-sm font-medium text-status-warning">
          {warning}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type DatumRow = {
  field: string;
  label: string;
  /** What the model read, as said; only when a reading is known. */
  read: string | null;
  /** What the QR gives as right; `null` for a datum it does not carry. */
  qr: string | null;
  differs: boolean;
};

const Differs = () => <span className="block font-semibold text-status-danger">No coincide</span>;

const WRAPS = 'whitespace-normal! [overflow-wrap:anywhere]';

/** Every datum of the document: its right answer, and what was read and printed to compare it with. */
function Data({
  draft,
  disabled,
  fiscal,
}: {
  draft: CaseDraft;
  disabled: boolean;
  fiscal: LabFiscalCodeDto | undefined;
}) {
  const { read } = draft.data;
  const found = fiscal && String(fiscal.status) === 'found' ? fiscal.fields : null;
  const qrCurrency = found?.find((f) => f.field === 'currency')?.accepts[0];
  const rows: DatumRow[] = DATA_FIELDS.map(({ field, label }) => {
    const value = read?.[field] ?? null;
    const accepts = found?.find((f) => f.field === field)?.accepts ?? [];
    return {
      field,
      label,
      read: read ? (value === null ? NOT_READ : formatValue(field, value, read.currency)) : null,
      qr: accepts.length ? accepts.map((a) => formatValue(field, a, qrCurrency)).join(' o ') : null,
      differs: disagrees(field, draft.value(field), accepts),
    };
  });
  const differences = rows.filter((r) => r.differs).length;
  const answer = (row: DatumRow) => <Answer field={row.field} label={row.label} draft={draft} disabled={disabled} />;
  const columns: DataTableColumn<DatumRow>[] = [
    {
      key: 'field',
      header: 'Dato',
      width: 130,
      rowHeader: true,
      cellClassName: WRAPS,
      cell: (row) => <span className="font-semibold text-text-main">{row.label}</span>,
    },
    { key: 'answer', header: 'Respuesta correcta', minWidth: 180, cellClassName: WRAPS, cell: answer },
    ...(read
      ? [{ key: 'read', header: 'Leyó el modelo', width: 145, cellClassName: WRAPS, cell: (row: DatumRow) => row.read }]
      : []),
    ...(found
      ? [
          {
            key: 'qr',
            header: 'Dice el QR',
            width: 145,
            cellClassName: WRAPS,
            cell: (row: DatumRow) => (
              <>
                {row.qr}
                {row.differs ? <Differs /> : null}
              </>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      {found ? (
        <p role="status" className={differences ? 'text-sm font-semibold text-status-danger' : 'sr-only'}>
          {differences === 0
            ? null
            : differences === 1
              ? '1 dato no coincide con el QR fiscal'
              : `${differences} datos no coinciden con el QR fiscal`}
        </p>
      ) : null}
      <div className="-mx-4 sm:-mx-5">
        <DataTable
          ariaLabel="Datos"
          rows={rows}
          rowKey={(row) => row.field}
          columns={columns}
          cardBreakpoint={560}
          renderMobileCard={(row) => (
            <div className="space-y-1 text-sm">
              <p className="font-semibold text-text-main">{row.label}</p>
              {answer(row)}
              {row.read !== null ? <p className="text-text-muted [overflow-wrap:anywhere]">{`Leyó el modelo: ${row.read}`}</p> : null}
              {row.qr !== null ? <p className="text-text-muted [overflow-wrap:anywhere]">{`Dice el QR: ${row.qr}`}</p> : null}
              {row.differs ? <Differs /> : null}
            </div>
          )}
        />
      </div>
    </>
  );
}

const LINE_INPUTS: { key: LineField; label: string; width: number; numeric?: boolean; wide?: boolean }[] = [
  { key: 'description', label: 'Descripción', width: 200, wide: true },
  { key: 'code', label: 'Código', width: 100 },
  { key: 'unit', label: 'Unidad', width: 88 },
  { key: 'quantity', label: 'Cantidad', width: 96, numeric: true },
  { key: 'unitPrice', label: 'Precio unitario', width: 152, numeric: true },
  { key: 'vatRate', label: 'IVA %', width: 84, numeric: true },
  { key: 'amount', label: 'Importe', width: 128, numeric: true },
];

const EMPTY_LINE = { code: '', description: '', quantity: '', unit: '', unitPrice: '', vatRate: '', amount: '' };

type LineRow = { line: LineDraft; index: number };

/** One datum of one line, named after both. */
function LineInput({
  row: { line, index },
  input,
  draft,
  disabled,
}: {
  row: LineRow;
  input: (typeof LINE_INPUTS)[number];
  draft: CaseDraft;
  disabled: boolean;
}) {
  const id = useId();
  const error = draft.errors[`/lines/${index}/${input.key}`] || undefined;
  return (
    <div className="space-y-1">
      <input
        type="text"
        className={setupInput}
        aria-label={`Renglón ${index + 1}: ${input.label}`}
        aria-describedby={error ? id : undefined}
        aria-invalid={Boolean(error)}
        value={line[input.key]}
        disabled={disabled}
        inputMode={input.numeric ? 'decimal' : undefined}
        onChange={(e) =>
          draft.setLines(
            draft.lines.map((l, i) => (i === index ? { ...l, [input.key]: e.target.value } : l)),
            `/lines/${index}/${input.key}`,
          )
        }
      />
      {error ? (
        <p id={id} role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Lines({ draft, disabled }: { draft: CaseDraft; disabled: boolean }) {
  const { lines } = draft;
  const readCount = draft.data.readLines?.length ?? 0;
  const add = () => {
    const line: LineDraft = { uid: Math.max(0, ...lines.map((l) => l.uid)) + 1, ...EMPTY_LINE };
    draft.setLines([...lines, line]);
  };
  const remove = ({ index }: LineRow) => (
    <button
      type="button"
      className={setupBtn}
      disabled={disabled}
      aria-label={`Quitar renglón ${index + 1}`}
      onClick={() => draft.setLines(lines.filter((_, i) => i !== index))}
    >
      Quitar
    </button>
  );
  const columns: DataTableColumn<LineRow>[] = [
    ...LINE_INPUTS.map((input) => ({
      key: input.key,
      header: input.label,
      ...(input.wide ? { minWidth: input.width } : { width: input.width }),
      cellClassName: WRAPS,
      cell: (row: LineRow) => <LineInput row={row} input={input} draft={draft} disabled={disabled} />,
    })),
    { key: 'remove', header: 'Quitar', width: 96, cell: remove },
  ];
  return (
    <SetupSection
      id="caso-renglones"
      title="Renglones"
      hint={
        draft.linesCorrected ? `Corregidos. Leyó ${readCount} ${readCount === 1 ? 'renglón' : 'renglones'}` : undefined
      }
    >
      {lines.length > 0 ? (
        <div className="-mx-4 sm:-mx-5">
          <DataTable
            ariaLabel="Renglones"
            rows={lines.map((line, index) => ({ line, index }))}
            rowKey={({ line }) => String(line.uid)}
            columns={columns}
            cardBreakpoint={920}
            renderMobileCard={(row) => (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-text-main">{`Renglón ${row.index + 1}`}</p>
                <div className="grid grid-cols-2 gap-2">
                  {LINE_INPUTS.map((input) => (
                    <div key={input.key} className={`min-w-0 space-y-1 ${input.wide ? 'col-span-2' : ''}`}>
                      <span aria-hidden="true" className="block text-sm text-text-muted">
                        {input.label}
                      </span>
                      <LineInput row={row} input={input} draft={draft} disabled={disabled} />
                    </div>
                  ))}
                </div>
                {remove(row)}
              </div>
            )}
          />
        </div>
      ) : null}
      <button type="button" className={setupBtn} disabled={disabled} onClick={add}>
        Agregar renglón
      </button>
    </SetupSection>
  );
}

/** The document beside every datum, and its lines under them. */
export function CaseEditor({
  draft,
  fiscal,
  disabled,
  severe,
  onSevere,
  document: preview,
  footer,
}: {
  draft: CaseDraft;
  /** The fiscal QR of the stored file; a new case has none. */
  fiscal?: LabFiscalCodeDto;
  disabled: boolean;
  severe: boolean;
  onSevere: (next: boolean) => void;
  document: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const id = useId();
  const { errors } = draft;
  // A refusal takes the person to the first datum it names.
  useEffect(() => {
    if (Object.values(errors).some(Boolean)) {
      window.document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);
  const aside = (
    <SetupSection id="caso-datos" title="Datos">
      <Data draft={draft} disabled={disabled} fiscal={fiscal} />
      <SwitchRow
        id={`${id}-severe`}
        label="Grave"
        checked={severe}
        disabled={disabled}
        onChange={onSevere}
      />
    </SetupSection>
  );
  return (
    <>
      {/* The document in sight while its data go by, once the table still fits beside it. */}
      <div className="grid gap-5 @[1272px]/workspace:grid-cols-[minmax(0,1fr)_minmax(600px,1.5fr)] @[1272px]/workspace:items-start">
        <div className="min-w-0 @[1272px]/workspace:sticky @[1272px]/workspace:top-20">
          <SetupSection id="caso-documento" title="Documento">
            {preview}
          </SetupSection>
        </div>
        <aside className="min-w-0">{aside}</aside>
      </div>
      <Lines draft={draft} disabled={disabled} />
      {footer}
    </>
  );
}
