'use client';

/**
 * "Para resolver": what blocks the approval (validation ERROR), what to look at (WARN), the
 * alerts ("Avisos") and the checks that passed, collapsed. Mirrors design/arconte-os/02.
 */

import Link from 'next/link';
import { ChevronDown, CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { formatMoney } from '../lib/format';
import {
  DOCUMENT_TYPE_LABEL,
  STATUS_LABEL,
  type DocumentStatus,
  alertIsWarning,
  severityOf,
  type ArconteDocument,
  type ArconteValidationCheck,
} from '../lib/contract';
import { firstMissingRequired, shortOf, type FieldKey } from '../lib/review';
import { Btn, Card } from './ui';

/** Short Spanish title of each check when it is not OK (the API's message is the detail). */
function titleOf(check: ArconteValidationCheck, doc: ArconteDocument): string {
  switch (check.code) {
    case 'REQUIRED':
      return 'Faltan datos obligatorios';
    case 'SUPPLIER_TAX_ID':
      return doc.supplierForeign ? 'Falta la identificación fiscal del exterior' : 'CUIT del proveedor inválido';
    case 'BUYER_TAX_ID':
      return 'CUIT del cliente inválido';
    case 'TOTALS':
      return 'El total no coincide con la suma de los importes';
    case 'LINES':
      return check.message.startsWith('No se leyeron') ? 'No se leyeron renglones' : 'Los renglones no coinciden con los importes';
    case 'VAT': {
      const rate = /^El ([\d,]+) % de /.exec(check.message)?.[1];
      return rate ? `El IVA no coincide con el ${rate} %` : 'El IVA no coincide con los renglones';
    }
    case 'CAE':
      return 'Revisá el CAE';
    case 'DUPLICATE':
      return 'Posible documento duplicado';
    case 'CONFIDENCE':
      return 'Campos con confianza baja';
    case 'QR':
      return 'Código QR fiscal';
    case 'REREAD':
    case 'CONTROL':
      return 'Las dos lecturas difieren';
    default:
      return check.code;
  }
}

/** The other document, with what the answer says of it. */
function looksLike(other: NonNullable<ArconteDocument['duplicateOf']>): string {
  const type = other.documentType ? (DOCUMENT_TYPE_LABEL[other.documentType] ?? other.documentType) : null;
  const number = other.documentNumber
    ? [other.pointOfSale, other.documentNumber].filter(Boolean).join('-')
    : null;
  const voucher = type
    ? [type, other.letter, number].filter(Boolean).join(' ')
    : number && `N.º ${number}`;
  const total = other.totalAmount ? formatMoney(other.totalAmount, other.currency) : null;
  const status = STATUS_LABEL[other.status as DocumentStatus] ?? other.status;
  return `Se parece a ${other.code}: ${[other.supplierName, voucher, total, status].filter(Boolean).join(' · ')}`;
}

/** Label of a passed check. */
function okLabel(code: string): string {
  const labels: Record<string, string> = {
    REQUIRED: 'Datos obligatorios',
    SUPPLIER_TAX_ID: 'CUIT del proveedor',
    BUYER_TAX_ID: 'CUIT del cliente',
    TOTALS: 'Subtotal + impuestos = total',
    LINES: 'Suma de renglones',
    VAT: 'IVA por alícuota',
    CAE: 'CAE',
    DUPLICATE: 'Duplicado',
    CONFIDENCE: 'Confianza de la lectura',
    QR: 'Código fiscal',
    REREAD: 'Lectura de control',
    CONTROL: 'Lectura de control',
  };
  return labels[code] ?? code;
}

const ORDER: Record<string, number> = {
  REREAD: 0,
  CONTROL: 0,
  CAE: 1,
  LINES: 2,
  SUPPLIER_TAX_ID: 3,
  BUYER_TAX_ID: 4,
  CONFIDENCE: 5,
  QR: 6,
};

/**
 * The fields a check is about when it carries no `field` of its own: a check on a field the
 * person cannot read is neither listed nor pointed at (its message would quote the hidden value).
 */
const CHECK_FIELDS: Record<string, readonly string[]> = {
  SUPPLIER_TAX_ID: ['supplierTaxId'],
  BUYER_TAX_ID: ['buyerTaxId'],
  CAE: ['cae', 'caeDueDate'],
  LINES: ['lines'],
  VAT: ['lines', 'netAmount', 'vatAmount'],
  TOTALS: ['netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount'],
};

function Row({
  tone,
  title,
  detail,
  code,
  action,
  children,
}: {
  tone: 'error' | 'warn' | 'low' | 'ok';
  title: string;
  detail: string;
  code: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'warn' ? TriangleAlert : tone === 'ok' ? CircleCheck : Info;
  return (
    <li
      data-severity={tone}
      className={[
        'grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-border-subtle px-4 py-[9px] first:border-t-0',
        tone === 'error' ? 'bg-status-danger-soft shadow-[inset_3px_0_0_0_var(--color-status-danger)]' : '',
      ].join(' ')}
    >
      <Icon
        aria-hidden="true"
        className={[
          'size-4 self-start mt-0.5',
          tone === 'error'
            ? 'text-status-danger'
            : tone === 'warn'
              ? 'text-status-warning'
              : tone === 'ok'
                ? 'text-status-success'
                : 'text-text-muted',
        ].join(' ')}
      />
      <div className="min-w-0">
        <span
          title={`Código técnico: ${code}`}
          className={[
            'block text-[13px] leading-[18px]',
            tone === 'error' ? 'text-sm font-semibold text-status-danger' : tone === 'warn' ? 'font-semibold' : 'font-medium',
          ].join(' ')}
        >
          {title}
        </span>
        <span className="block text-xs leading-4 text-text-muted">{detail}</span>
        {children}
      </div>
      {action}
    </li>
  );
}

function Group({
  icon,
  count,
  preview,
  children,
  testId,
  ok,
}: {
  icon: React.ReactNode;
  count: string;
  preview: string;
  children: React.ReactNode;
  testId: string;
  ok?: boolean;
}) {
  return (
    <details data-testid={testId} className="group border-t border-border-subtle">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 sm:min-h-0 text-[13px] font-semibold leading-5 text-text-muted hover:bg-surface-alt [&::-webkit-details-marker]:hidden">
        <span className={ok ? 'text-status-success' : ''}>{icon}</span>
        <span>{count}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-normal">{preview}</span>
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <ul className="border-t border-border-subtle bg-surface-alt/50">{children}</ul>
    </details>
  );
}

export default function ToResolvePanel({
  doc,
  checks,
  low,
  dirty,
  canSave,
  saving,
  readOnly,
  canReread,
  canRead,
  onGo,
  onLines,
  onSave,
}: {
  doc: ArconteDocument;
  checks: ArconteValidationCheck[];
  low: FieldKey[];
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  /** Approved or exported: nothing is pending. */
  readOnly: boolean;
  canReread: boolean;
  /** A field the person cannot read is never pointed at (its value is hidden, not missing). */
  canRead: (field: string) => boolean;
  onGo: (field: string) => void;
  onLines: () => void;
  onSave: () => void;
}) {
  const visible = (c: ArconteValidationCheck) =>
    (c.field ? canRead(c.field) : true) && (CHECK_FIELDS[c.code] ?? []).every(canRead);
  const shown = checks.filter(visible);
  const hiddenErrors = checks.some((c) => !visible(c) && severityOf(c) === 'ERROR');
  const lowReadable = low.filter(canRead);
  const errors = shown.filter((c) => severityOf(c) === 'ERROR');
  const warns = shown
    .filter((c) => severityOf(c) === 'WARN')
    .sort((a, b) => (ORDER[a.code] ?? 9) - (ORDER[b.code] ?? 9));
  const oks = shown.filter((c) => severityOf(c) === 'OK');
  const alerts = doc.alerts ?? [];

  const goTo = (check: ArconteValidationCheck): string | null =>
    check.field ?? (check.code === 'REQUIRED' ? firstMissingRequired(doc, canRead) : null);

  const action = (check: ArconteValidationCheck) => {
    const field = goTo(check);
    if (field) {
      return (
        <Btn size="sm" aria-label={`Ir al campo: ${shortOf(field)}`} onClick={() => onGo(field)}>
          Ir al campo
        </Btn>
      );
    }
    if (check.code === 'LINES') {
      return (
        <Btn size="sm" onClick={onLines}>
          Ver renglones
        </Btn>
      );
    }
    return null;
  };

  return (
    <Card
      aria-labelledby="arconte-todo-title"
      data-testid="to-resolve"
      className={errors.length ? 'border-status-danger/35' : ''}
    >
      <div className="flex min-h-[50px] items-center gap-2 border-b border-border-subtle px-4 py-3">
        <h2 id="arconte-todo-title" className="flex-1 font-display text-sm font-bold leading-5 tracking-tight">
          Para resolver
        </h2>
        <span role="status" className="flex items-center gap-1.5">
          {errors.length ? (
            <StatusBadge status="danger" className="!rounded !px-1.5 !py-0 !text-xs !leading-[18px]">
              {errors.length} {errors.length === 1 ? 'error' : 'errores'}
            </StatusBadge>
          ) : null}
          {warns.length ? (
            <StatusBadge status="warning" className="!rounded !px-1.5 !py-0 !text-xs !leading-[18px]">
              {warns.length} {warns.length === 1 ? 'advertencia' : 'advertencias'}
            </StatusBadge>
          ) : null}
        </span>
      </div>

      {dirty && !readOnly ? (
        <div className="flex flex-wrap items-center gap-2.5 bg-status-info-soft px-4 py-2 text-xs font-medium leading-4 text-status-info">
          <Info className="size-4" aria-hidden="true" />
          <span className="min-w-[180px] flex-1">Hay cambios sin guardar. Las validaciones se recalculan al guardar.</span>
          <Btn size="sm" disabled={!canSave || saving} onClick={onSave}>
            Guardar y revalidar
          </Btn>
        </div>
      ) : null}

      {errors.length === 0 && hiddenErrors ? (
        <p className="px-4 py-3 text-xs leading-4 text-text-muted">
          Hay controles pendientes sobre campos que no podés ver.
        </p>
      ) : null}

      {errors.length === 0 && !hiddenErrors && doc.status === 'error' ? (
        <div className="flex items-center gap-2.5 bg-status-warning-soft px-4 py-3 text-status-warning">
          <TriangleAlert className="size-5 shrink-0" aria-hidden="true" />
          <div className="flex min-w-0 flex-col">
            <b className="font-display text-sm font-bold leading-5">Todavía no se puede aprobar</b>
            <span className="text-xs leading-4">{canReread ? 'Arconte no pudo leer el documento: releelo para poder aprobarlo.' : 'Arconte no pudo leer el documento.'}</span>
          </div>
        </div>
      ) : null}

      {errors.length === 0 && !hiddenErrors && doc.status !== 'error' && doc.status !== 'processing' ? (
        <div className="flex items-center gap-2.5 bg-status-success-soft px-4 py-3 text-status-success">
          <CircleCheck className="size-5" aria-hidden="true" />
          <div className="flex flex-col">
            <b className="font-display text-sm font-bold leading-5">
              {doc.status === 'approved' ? 'Documento aprobado' : doc.status === 'exported' ? 'Documento exportado' : 'Listo para aprobar'}
            </b>
            <span className="text-xs leading-4">
              {warns.length
                ? `No hay errores que bloqueen. Quedan ${warns.length} ${warns.length === 1 ? 'advertencia' : 'advertencias'} para revisar, que no impiden aprobar.`
                : 'No hay errores ni advertencias.'}
            </span>
          </div>
        </div>
      ) : null}

      {errors.length + warns.length > 0 ? (
        <ul>
          {[...errors, ...warns].map((c) => (
            <Row
              key={`${c.code}-${c.message}`}
              tone={severityOf(c) === 'ERROR' ? 'error' : 'warn'}
              title={titleOf(c, doc)}
              detail={c.code === 'DUPLICATE' && doc.duplicateOf ? looksLike(doc.duplicateOf) : c.message}
              code={c.code}
              action={action(c)}
            >
              {c.code === 'DUPLICATE' && doc.duplicateOf ? (
                <Link
                  href={`/arconte/mesa-de-entrada/${doc.duplicateOf.id}`}
                  className="inline-flex min-h-11 items-center text-xs font-semibold text-primary underline sm:min-h-0"
                >
                  Abrir {doc.duplicateOf.code}
                </Link>
              ) : null}
              {c.code === 'CONFIDENCE' && lowReadable.length > 0 ? (
                <div className="mt-1 flex flex-wrap">
                  {lowReadable.map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-label={`Ir al campo: ${shortOf(k)}`}
                      onClick={() => onGo(k)}
                      className="mr-1 mt-1 h-11 sm:h-5 rounded border border-status-warning/30 bg-status-warning-soft px-1.5 text-xs font-semibold tabular-nums text-status-warning hover:border-status-warning"
                    >
                      {shortOf(k)}
                    </button>
                  ))}
                </div>
              ) : null}
            </Row>
          ))}
        </ul>
      ) : null}

      {alerts.length > 0 ? (
        <Group
          testId="alerts-group"
          icon={<Info className="size-4" aria-hidden="true" />}
          count={`Avisos · ${alerts.length}`}
          preview={alerts.map((a) => a.label).join(' · ')}
        >
          {alerts.map((a) => (
            <Row
              key={`${a.code}-${a.message}`}
              tone={alertIsWarning(a) ? 'warn' : 'low'}
              title={a.label}
              detail={a.message}
              code={a.code}
            />
          ))}
        </Group>
      ) : null}

      <Group
        testId="ok-group"
        ok
        icon={<CircleCheck className="size-4" aria-hidden="true" />}
        count={`${oks.length} ${oks.length === 1 ? 'control correcto' : 'controles correctos'}`}
        preview={oks.map((c) => okLabel(c.code)).join(' · ')}
      >
        {oks.map((c) => (
          <Row key={c.code} tone="ok" title={okLabel(c.code)} detail={c.message} code={c.code} />
        ))}
      </Group>
    </Card>
  );
}
