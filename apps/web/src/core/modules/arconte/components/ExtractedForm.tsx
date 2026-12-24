'use client';

/**
 * "Datos extraídos": the form in the reading order of an invoice (Proveedor, Comprobante,
 * Cliente, Importes with its reconciliation, Datos fiscales). Mirrors design/arconte-os/02.
 */

import { useState } from 'react';
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import {
  fieldConfidenceOf,
  type ArconteDocument,
} from '../lib/contract';
import { dmyToIso, formatMoney, formatNumber, maskDate, parseAmount } from '../lib/format';
import {
  FIELDS,
  changedFields,
  labelOf,
  reconciliationOf,
  textOf,
  vatByRate,
  type Draft,
  type FieldKey,
  type FieldMessage,
  type LineDraft,
} from '../lib/review';
import { DOCUMENT_TYPE_LABEL } from '../lib/contract';
import type { ArconteFieldAccess } from '../lib/fieldAccess';
import { Btn, FOCUS } from './ui';

const NO_ACCESS = 'Sin acceso';
const READ_ONLY_HINT = 'Solo lectura: no tenés permiso para editar este campo.';
const NO_ACCESS_HINT = 'No tenés permiso para ver este campo.';
const AMOUNTS: FieldKey[] = ['netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount'];

const INPUT =
  'h-11 sm:h-9 w-full rounded-lg border bg-surface px-3 text-sm leading-5 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted';

function inputTone(low: boolean, error: boolean): string {
  if (error) return 'border-status-danger bg-status-danger-soft/45';
  if (low) return 'border-status-warning';
  return 'border-border-strong';
}

interface FormProps {
  doc: ArconteDocument;
  draft: Draft;
  threshold: number;
  locked: boolean;
  /** What the person may read and edit of each field (S5). */
  access: ArconteFieldAccess;
  messages: Record<string, FieldMessage>;
  /** Fields read below the threshold (and not corrected). */
  low: ReadonlySet<string>;
  lines: LineDraft[];
  /** A VAT check of the last validation already explains the mismatch with the lines. */
  vatExplained: boolean;
  onText: (key: FieldKey, text: string) => void;
}

function Chip({ doc, draft, k, low, hidden }: { doc: ArconteDocument; draft: Draft; k: FieldKey; low: boolean; hidden: boolean }) {
  if (hidden) return null;
  const edited = new Set<string>(changedFields(doc, draft));
  const confidence = fieldConfidenceOf(doc)[k];
  if (edited.has(k)) return <span className="text-xs font-medium text-status-info">editado</span>;
  if ((doc.correctedFields ?? []).includes(k)) return <span className="text-xs font-medium text-status-info">corregido</span>;
  if (FIELDS[k].kind !== 'bool' && textOf(doc, draft, k).trim() === '') {
    return <span className="text-xs font-medium text-text-muted">vacío</span>;
  }
  if (low && confidence !== undefined) {
    return (
      <span
        data-testid={`confidence-${k}`}
        className="inline-flex h-[18px] items-center whitespace-nowrap rounded border border-status-warning/30 bg-status-warning-soft px-1.5 text-xs font-semibold tabular-nums text-status-warning"
      >
        Revisar · {Math.round(confidence)}%
      </span>
    );
  }
  return null;
}

function Msg({
  k,
  message,
  extra,
}: {
  k: string;
  message?: FieldMessage;
  extra?: React.ReactNode;
}) {
  if (!message) return <div id={`m-${k}`} hidden />;
  const err = message.level === 'error';
  return (
    <div
      id={`m-${k}`}
      role={err ? 'alert' : undefined}
      className={['mt-1 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs leading-4', err ? 'text-status-danger' : 'text-status-warning'].join(' ')}
    >
      {err ? (
        <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-[200px] flex-1">{message.text}</span>
      {extra}
    </div>
  );
}

function Control({
  k,
  props,
  money,
}: {
  k: FieldKey;
  props: FormProps;
  money?: boolean;
}) {
  const { doc, draft, low, messages, onText, access } = props;
  const noRead = !access.canRead(k);
  const locked = props.locked || !access.canEdit(k);
  const def = FIELDS[k];
  const value = textOf(doc, draft, k);
  const isLow = low.has(k);
  const err = messages[k]?.level === 'error';
  const [touched, setTouched] = useState(false);

  if (noRead) {
    return (
      <input
        id={`f-${k}`}
        type="text"
        value={NO_ACCESS}
        disabled
        title={NO_ACCESS_HINT}
        aria-describedby={`m-${k}`}
        className={`${INPUT} border-border-strong italic ${money ? 'pl-7' : ''}`}
      />
    );
  }
  if (def.kind === 'select') {
    return (
      <select
        id={`f-${k}`}
        value={value}
        disabled={locked}
        title={!props.locked && locked ? READ_ONLY_HINT : undefined}
        onChange={(ev) => onText(k, ev.target.value)}
        className={`${INPUT} ${inputTone(isLow, err)} ${FOCUS}`}
      >
        {!value ? <option value="" /> : null}
        {Object.entries(DOCUMENT_TYPE_LABEL).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    );
  }
  const badDate = def.kind === 'date' && value !== '' && dmyToIso(value) === null && (touched || value.length === 10);
  const badMoney = def.kind === 'money' && value.trim() !== '' && parseAmount(value) === null;
  const invalid = err || badDate || badMoney;
  return (
    <>
      <input
        id={`f-${k}`}
        type="text"
        value={value}
        disabled={locked}
        title={!props.locked && locked ? READ_ONLY_HINT : undefined}
        inputMode={def.kind === 'money' ? 'decimal' : def.kind === 'date' ? 'numeric' : undefined}
        maxLength={def.kind === 'date' ? 10 : undefined}
        placeholder={def.kind === 'date' ? 'dd/mm/aaaa' : undefined}
        aria-required={def.required ? true : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={`m-${k}${badDate ? ` e-${k}` : ''}`}
        onChange={(ev) => onText(k, def.kind === 'date' ? maskDate(ev.target.value) : ev.target.value)}
        onBlur={() => {
          setTouched(true);
          if (def.kind === 'money') {
            const n = parseAmount(value);
            if (n !== null) onText(k, formatNumber(n, 2, 2));
          }
        }}
        className={[
          INPUT,
          inputTone(isLow, invalid),
          def.mono ? 'font-mono text-[13px]' : '',
          def.kind === 'money' ? 'text-right tabular-nums' : '',
          money ? 'pl-7' : '',
          FOCUS,
        ].join(' ')}
      />
      {badDate ? (
        <p id={`e-${k}`} role="alert" className="mt-1 text-xs leading-4 text-status-danger">
          Fecha inválida. Usá dd/mm/aaaa.
        </p>
      ) : null}
    </>
  );
}

function Fld({ k, props, className }: { k: FieldKey; props: FormProps; className?: string }) {
  const { doc, draft, low, messages } = props;
  return (
    <div className={['min-w-0 scroll-mt-40 rounded-lg', className ?? ''].join(' ')} data-field={k}>
      <div className="mb-1 flex min-h-5 flex-wrap items-center gap-x-2">
        <label htmlFor={`f-${k}`} className="text-[13px] font-semibold leading-4 text-text-main">
          {labelOf(k, doc.supplierForeign)}
          {FIELDS[k].required ? (
            <span className="font-bold text-status-danger" aria-hidden="true">
              {' '}
              *
            </span>
          ) : null}
        </label>
        <Chip doc={doc} draft={draft} k={k} low={low.has(k)} hidden={!props.access.canRead(k)} />
      </div>
      <Control k={k} props={props} />
      <Msg k={k} message={messages[k]} />
    </div>
  );
}

function SectionTitle({ id, children, aside }: { id: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex min-h-7 items-center justify-between gap-3">
      <h3 id={id} className="font-display text-sm font-bold leading-5 tracking-tight">
        {children}
      </h3>
      {aside}
    </div>
  );
}

const SECTION = 'border-t border-border-subtle py-[18px] first:border-t-0 first:pt-0 last:pb-0';

function AmountRow({ k, props, first, total }: { k: FieldKey; props: FormProps; first?: boolean; total?: boolean }) {
  const { doc, draft, low, messages } = props;
  const message = messages[k];
  const currency = textOf(doc, draft, 'currency').toUpperCase();
  const prefix = !currency ? '' : currency === 'USD' ? 'US$' : '$';
  const R = reconciliationOf(doc, draft);
  const extra =
    k === 'totalAmount' && R.bad && R.difference !== null && !props.locked && props.access.canEdit('totalAmount') && AMOUNTS.every((a) => props.access.canRead(a)) ? (
      <Btn size="sm" data-usecalculated onClick={() => props.onText('totalAmount', formatNumber(R.calculated, 2, 2))}>
        Usar calculado
      </Btn>
    ) : null;
  return (
    <div
      data-field={k}
      className={[
        'grid scroll-mt-40 grid-cols-1 items-center gap-x-3 gap-y-1 px-3 py-1.5 @min-[420px]:grid-cols-[minmax(0,1fr)_192px]',
        first ? '' : 'border-t border-border-subtle',
        total ? 'bg-surface' : '',
      ].join(' ')}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <label htmlFor={`f-${k}`} className={['text-[13px] leading-4 text-text-main', total ? 'text-sm font-bold' : 'font-semibold'].join(' ')}>
          {FIELDS[k].label}
        </label>
        <Chip doc={doc} draft={draft} k={k} low={low.has(k)} hidden={!props.access.canRead(k)} />
      </div>
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-text-muted">
          {prefix}
        </span>
        <Control k={k} props={props} money />
      </div>
      <div className="col-span-full mb-1 mt-0.5">
        <Msg k={k} message={message} extra={extra} />
      </div>
    </div>
  );
}

function Reconciliation({ props }: { props: FormProps }) {
  const { doc, draft, lines } = props;
  // With an amount hidden the sum cannot be computed: say nothing instead of a false difference.
  const visible = AMOUNTS.every((a) => props.access.canRead(a));
  const R = visible ? reconciliationOf(doc, draft) : { ...reconciliationOf(doc, draft), applies: false, difference: null };
  const cur = textOf(doc, draft, 'currency');
  const rates = vatByRate(lines);
  const vat = parseAmount(textOf(doc, draft, 'vatAmount'));
  const ratesSum = rates.reduce((a, [, v]) => a + v, 0);
  return (
    <div className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface-alt/40" data-testid="reconciliation">
      <AmountRow k="netAmount" props={props} first />
      <AmountRow k="nonTaxedAmount" props={props} />
      <AmountRow k="vatAmount" props={props} />
      {rates.length > 0 && vat !== null ? (
        Math.abs(ratesSum - vat) <= 1 ? (
          rates.map(([rate, value]) => (
            <div key={rate} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-3 pb-1 @min-[420px]:grid-cols-[minmax(0,1fr)_192px] text-xs leading-4 text-text-muted">
              <span className="pl-3">IVA {formatNumber(rate, 0, 2)}% · según renglones</span>
              <span className="pr-[13px] text-right tabular-nums">{formatNumber(value, 2, 2)}</span>
            </div>
          ))
        ) : props.vatExplained ? null : (
          <div className="px-3 pb-1 text-xs leading-4 text-status-warning">
            <span className="pl-3">
              Los renglones suman {formatMoney(ratesSum, cur)} de IVA y no coinciden con el IVA leído.
            </span>
          </div>
        )
      ) : null}
      <AmountRow k="perceptionsAmount" props={props} />
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 @min-[420px]:grid-cols-[minmax(0,1fr)_192px] border-t border-border-strong bg-surface-alt px-3 py-2 text-[13px] font-bold leading-5">
        <span>
          Suma calculada{' '}
          <span className="text-xs font-normal text-text-muted">· neto + no gravado + IVA + otros</span>
        </span>
        <span data-testid="calculated" className="pr-[13px] text-right text-sm tabular-nums">
          {visible ? formatMoney(R.calculated, cur) : '—'}
        </span>
      </div>
      <AmountRow k="totalAmount" props={props} total />
      <div
        data-testid="difference"
        data-state={!R.applies || R.difference === null ? 'na' : R.bad ? 'bad' : 'ok'}
        className={[
          'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 @min-[420px]:grid-cols-[minmax(0,1fr)_192px] border-t border-border-subtle px-3 py-2 text-[13px] font-semibold leading-5',
          !R.applies || R.difference === null
            ? 'font-medium text-text-muted'
            : R.bad
              ? 'bg-status-danger-soft text-status-danger shadow-[inset_3px_0_0_0_var(--color-status-danger)]'
              : 'bg-status-success-soft text-status-success',
        ].join(' ')}
      >
        {!R.applies || R.difference === null ? (
          <>
            <span>Diferencia</span>
            <span className="pr-[13px] text-right">—</span>
          </>
        ) : R.bad ? (
          <>
            <span className="flex items-center gap-2">
              <CircleAlert className="size-4" aria-hidden="true" />
              Diferencia (leído − calculado)
            </span>
            <span className="pr-[13px] text-right text-sm font-bold tabular-nums">
              {formatMoney(Math.abs(R.difference), cur)}
            </span>
          </>
        ) : (
          <>
            <span className="flex items-center gap-2">
              <CircleCheck className="size-4" aria-hidden="true" />
              {Math.abs(R.difference) < 0.005 ? 'El total coincide con la suma' : 'Diferencia dentro de la tolerancia'}
            </span>
            <span className="pr-[13px] text-right tabular-nums">{formatMoney(Math.abs(R.difference), cur)}</span>
          </>
        )}
      </div>
    </div>
  );
}

export default function ExtractedForm(props: FormProps) {
  const { doc, draft, locked, onText } = props;
  return (
    <form className="@container p-5" autoComplete="off" onSubmit={(ev) => ev.preventDefault()} aria-label="Datos extraídos del documento">
      <section className={SECTION} aria-labelledby="sec-supplier">
        <SectionTitle id="sec-supplier">Proveedor</SectionTitle>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 @min-[420px]:grid-cols-2">
          <Fld k="supplierName" props={props} className="col-span-full" />
          <Fld k="supplierTaxId" props={props} />
          <div className="flex items-center self-start @min-[420px]:h-[60px] @min-[420px]:pt-6">
            <label className="flex min-h-11 cursor-pointer items-center gap-1.5 text-[13px] @min-[420px]:min-h-0 text-text-main">
              <input
                id="f-supplierForeign"
                type="checkbox"
                className="size-4 accent-primary"
                disabled={locked || !props.access.canEdit('supplierForeign')}
                title={!props.access.canRead('supplierForeign') ? NO_ACCESS_HINT : undefined}
                checked={textOf(doc, draft, 'supplierForeign') === 'true'}
                onChange={(ev) => onText('supplierForeign', ev.target.checked ? 'true' : '')}
              />
              Proveedor del exterior
            </label>
          </div>
        </div>
      </section>
      <section className={SECTION} aria-labelledby="sec-doc">
        <SectionTitle id="sec-doc">Comprobante</SectionTitle>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 @min-[420px]:grid-cols-2">
          <Fld k="documentType" props={props} />
          <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
            <Fld k="letter" props={props} />
            <Fld k="pointOfSale" props={props} />
          </div>
          <Fld k="documentNumber" props={props} />
          <Fld k="issueDate" props={props} />
          <Fld k="dueDate" props={props} />
          <Fld k="paymentTerms" props={props} />
        </div>
      </section>
      <section className={SECTION} aria-labelledby="sec-buyer">
        <SectionTitle id="sec-buyer">Cliente</SectionTitle>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 @min-[420px]:grid-cols-2">
          <Fld k="buyerName" props={props} />
          <Fld k="buyerTaxId" props={props} />
        </div>
      </section>
      <section className={SECTION} aria-labelledby="sec-amounts">
        <SectionTitle
          id="sec-amounts"
          aside={
            <div className="flex scroll-mt-40 flex-col items-end rounded-lg" data-field="currency">
              <div className="flex items-center gap-2">
                <label htmlFor="f-currency" className="text-xs font-medium text-text-muted">
                  Moneda
                </label>
                <input
                  id="f-currency"
                  type="text"
                  value={props.access.canRead('currency') ? textOf(doc, draft, 'currency') : NO_ACCESS}
                  disabled={locked || !props.access.canEdit('currency')}
                  title={!props.access.canRead('currency') ? NO_ACCESS_HINT : undefined}
                  maxLength={props.access.canRead('currency') ? 3 : undefined}
                  aria-invalid={props.messages.currency?.level === 'error' || undefined}
                  aria-describedby="m-currency"
                  onChange={(ev) => onText('currency', ev.target.value.toUpperCase())}
                  className={`h-11 sm:h-9 w-[76px] rounded-lg border px-2 text-center text-[13px] disabled:bg-surface-alt ${
                    props.messages.currency?.level === 'error' ? inputTone(false, true) : 'border-border-strong bg-surface'
                  } ${FOCUS}`}
                />
              </div>
              <Msg k="currency" message={props.messages.currency} />
            </div>
          }
        >
          Importes
        </SectionTitle>
        <Reconciliation props={props} />
      </section>
      <section className={SECTION} aria-labelledby="sec-fiscal">
        <SectionTitle id="sec-fiscal">Datos fiscales</SectionTitle>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 @min-[420px]:grid-cols-2">
          <Fld k="cae" props={props} />
          <Fld k="caeDueDate" props={props} />
        </div>
      </section>
    </form>
  );
}
