'use client';

import React, { useEffect, useId } from 'react';
import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatNumber, maskDate, parseAmount } from '@/core/modules/arconte/lib/format';
import type { LineDraft, LineField } from '@/core/modules/arconte/lib/review';
import {
  SetupField,
  SetupSection,
  SwitchRow,
  setupBtn,
  setupInput,
} from '@/core/setup/components/ui';
import type { CaseDraft } from './caseDraft';
import { AMOUNTS, DATA_FIELDS, DATES, formatValue, warningOf } from './values';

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

function Field({ field, label, draft, disabled }: { field: string; label: string; draft: CaseDraft; disabled: boolean }) {
  const id = useId();
  const value = draft.text(field);
  const read = draft.data.read?.[field] ?? null;
  const note = !draft.corrected(field)
    ? undefined
    : read === null
      ? 'Corregido. No lo leyó'
      : `Corregido. Leyó ${formatValue(field, read, draft.data.read?.currency)}`;
  const warning = warningOf(field, value, draft.text('supplierForeign') === 'true');
  const options = OPTIONS[field];
  return (
    <SetupField id={id} label={label} hint={note} warning={warning} error={draft.errors[`/fields/${field}`] || undefined}>
      {(aria) =>
        options ? (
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
        )
      }
    </SetupField>
  );
}

const LINE_INPUTS: { key: LineField; label: string; numeric?: boolean; wide?: boolean }[] = [
  { key: 'description', label: 'Descripción', wide: true },
  { key: 'code', label: 'Código' },
  { key: 'unit', label: 'Unidad' },
  { key: 'quantity', label: 'Cantidad', numeric: true },
  { key: 'unitPrice', label: 'Precio unitario', numeric: true },
  { key: 'vatRate', label: 'IVA %', numeric: true },
  { key: 'amount', label: 'Importe', numeric: true },
];

const EMPTY_LINE = { code: '', description: '', quantity: '', unit: '', unitPrice: '', vatRate: '', amount: '' };

function Lines({ draft, disabled }: { draft: CaseDraft; disabled: boolean }) {
  const id = useId();
  const { lines } = draft;
  const readCount = draft.data.readLines?.length ?? 0;
  const change = (index: number, key: LineField, next: string) =>
    draft.setLines(
      lines.map((line, i) => (i === index ? { ...line, [key]: next } : line)),
      `/lines/${index}/${key}`,
    );
  const add = () => {
    const line: LineDraft = { uid: Math.max(0, ...lines.map((l) => l.uid)) + 1, ...EMPTY_LINE };
    draft.setLines([...lines, line]);
  };
  return (
    <SetupSection
      id="caso-renglones"
      title="Renglones"
      hint={
        draft.linesCorrected ? `Corregidos. Leyó ${readCount} ${readCount === 1 ? 'renglón' : 'renglones'}` : undefined
      }
    >
      {lines.map((line, index) => (
        <fieldset key={line.uid} className="min-w-0 border-b border-border-subtle pb-4">
          <legend className="mb-2 text-sm font-semibold text-text-main">{`Renglón ${index + 1}`}</legend>
          <div className="grid gap-3 sm:grid-cols-2 @[960px]/workspace:grid-cols-4">
            {LINE_INPUTS.map((input) => (
              <div key={input.key} className={`min-w-0 ${input.wide ? 'sm:col-span-2' : ''}`}>
                <SetupField
                  id={`${id}-${line.uid}-${input.key}`}
                  label={input.label}
                  error={draft.errors[`/lines/${index}/${input.key}`] || undefined}
                >
                  {(aria) => (
                    <input
                      {...aria}
                      type="text"
                      className={setupInput}
                      value={line[input.key]}
                      disabled={disabled}
                      inputMode={input.numeric ? 'decimal' : undefined}
                      onChange={(e) => change(index, input.key, e.target.value)}
                    />
                  )}
                </SetupField>
              </div>
            ))}
          </div>
          <button
            type="button"
            className={`${setupBtn} mt-3`}
            disabled={disabled}
            aria-label={`Quitar renglón ${index + 1}`}
            onClick={() => draft.setLines(lines.filter((_, i) => i !== index))}
          >
            Quitar
          </button>
        </fieldset>
      ))}
      <button type="button" className={setupBtn} disabled={disabled} onClick={add}>
        Agregar renglón
      </button>
    </SetupSection>
  );
}

/** The document beside every datum, and its lines under them. */
export function CaseEditor({
  draft,
  disabled,
  severe,
  onSevere,
  document: preview,
  footer,
}: {
  draft: CaseDraft;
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
      {DATA_FIELDS.map(({ field, label }) => (
        <Field key={field} field={field} label={label} draft={draft} disabled={disabled} />
      ))}
      <SwitchRow
        id={`${id}-severe`}
        label="Grave"
        hint="Fallarlo es serio."
        checked={severe}
        disabled={disabled}
        onChange={onSevere}
      />
    </SetupSection>
  );
  return (
    <>
      {/* The columns of Setup, with the document in sight while its data go by. */}
      <div className="grid gap-5 @[960px]/workspace:grid-cols-[minmax(0,1fr)_340px] @[960px]/workspace:items-start">
        <div className="min-w-0 @[960px]/workspace:sticky @[960px]/workspace:top-20">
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
