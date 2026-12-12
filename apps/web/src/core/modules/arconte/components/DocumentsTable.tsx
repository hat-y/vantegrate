'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { arconteDocuments } from '../lib/client';
import { CircleCheck, TriangleAlert, MessageCircle, Mail, Upload } from 'lucide-react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  DOCUMENT_TYPE_LABEL,
  SOURCE_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  alertIsWarning,
  confidenceOf,
  statusOf,
  type ArconteDocument,
  type DocumentSource,
} from '../lib/contract';
import { formatMoney, isoToDmy } from '../lib/format';
import { Pulse } from './ui';

export type ColumnKey = 'num' | 'fecha' | 'conf';

export const COLUMN_LABEL: Record<ColumnKey, string> = {
  num: 'Número y tipo',
  fecha: 'Fecha',
  conf: 'Confianza',
};

export const SOURCE_ICON = {
  upload: Upload,
  whatsapp: MessageCircle,
  email: Mail,
} as const;

export function isExportable(doc: Pick<ArconteDocument, 'status'>): boolean {
  return doc.status === 'approved' || doc.status === 'exported';
}

export function documentHref(id: string): string {
  return `/arconte/documentos/${encodeURIComponent(id)}`;
}

function numberOf(doc: ArconteDocument): string {
  if (!doc.documentNumber) return '';
  const head = [doc.letter, [doc.pointOfSale, doc.documentNumber].filter(Boolean).join('-')]
    .filter(Boolean)
    .join(' ');
  return head;
}

function SupplierCell({ doc }: { doc: ArconteDocument }) {
  if (!doc.supplierName) return <span className="text-text-muted">—</span>;
  return (
    <>
      <span className="block truncate font-medium" title={doc.supplierName}>
        {doc.supplierName}
      </span>
      <span className="block truncate font-mono text-xs leading-4 text-text-muted">
        {doc.supplierForeign ? (
          <span className="font-sans" title="Proveedor del exterior, sin CUIT">
            Exterior
          </span>
        ) : (
          doc.supplierTaxId
        )}
      </span>
    </>
  );
}

function ConfidenceCell({ doc, threshold }: { doc: ArconteDocument; threshold: number }) {
  const value = confidenceOf(doc);
  if (value === null) return <span className="text-text-muted">—</span>;
  const low = value < threshold;
  return (
    <span
      className={['flex items-center justify-end gap-2 tabular-nums', low ? 'font-semibold text-status-warning' : ''].join(' ')}
      title={low ? `Por debajo del umbral de ${threshold}%` : undefined}
    >
      {value}%
      <span aria-hidden="true" className="h-1 w-8 overflow-hidden rounded-full bg-border-subtle">
        <i
          className={['block h-full', low ? 'bg-status-warning' : 'bg-status-success'].join(' ')}
          style={{ width: `${Math.min(100, value)}%` }}
        />
      </span>
    </span>
  );
}

function AlertCell({ doc }: { doc: ArconteDocument }) {
  if (doc.alertCount <= 0) return null;
  const labels = doc.alerts.filter(alertIsWarning).map((a) => a.label);
  const text = doc.alertCount === 1 ? '1 alerta' : `${doc.alertCount} alertas`;
  return (
    <span
      role="img"
      aria-label={labels.length ? `${text}: ${labels.join(', ')}` : text}
      title={labels.join('\n')}
      className="inline-flex h-6 items-center gap-1 rounded-md border border-status-warning/30 bg-status-warning-soft px-1.5 text-xs font-semibold text-status-warning"
    >
      <TriangleAlert className="size-4" aria-hidden="true" />
      {doc.alertCount}
    </span>
  );
}

const TH = 'px-3 py-3 text-xs font-semibold uppercase leading-4 tracking-wider whitespace-nowrap';
const TD = 'px-3 py-3 align-middle overflow-hidden text-ellipsis whitespace-nowrap border-t border-border-subtle';

/** Fixed row window. The list is capped at 500, and only the rows in view are painted. */
const ROW_PX = 72;
const VIEW_PX = 512;
const OVERSCAN = 8;

function windowOf(count: number, scrollTop: number) {
  const start = Math.max(0, Math.floor(scrollTop / ROW_PX) - OVERSCAN);
  const span = Math.ceil(VIEW_PX / ROW_PX) + OVERSCAN * 2;
  const end = Math.min(count, start + span);
  return { start, end };
}

export default function DocumentsTable({
  docs,
  hidden,
  selected,
  fresh,
  threshold,
  onToggle,
  onToggleAll,
}: {
  docs: ArconteDocument[];
  hidden: ReadonlySet<ColumnKey>;
  selected: ReadonlySet<string>;
  fresh: ReadonlySet<string>;
  threshold: number;
  onToggle: (id: string, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [scrollTop, setScrollTop] = useState(0);
  const exportable = docs.filter(isExportable);
  const allOn = exportable.length > 0 && exportable.every((d) => selected.has(d.id));
  const someOn = !allOn && exportable.some((d) => selected.has(d.id));
  const { start, end } = windowOf(docs.length, scrollTop);
  const rows = docs.slice(start, end);
  const colSpan =
    6 + (hidden.has('num') ? 0 : 1) + (hidden.has('fecha') ? 0 : 1) + (hidden.has('conf') ? 0 : 1);

  return (
    <div
      data-testid="arconte-table-scroll"
      className="max-h-[32rem] overflow-auto"
      onScroll={(ev) => setScrollTop(ev.currentTarget.scrollTop)}
    >
      <table className="w-full min-w-[1000px] table-fixed border-collapse text-left text-sm">
        <caption className="sr-only">Documentos recibidos por Arconte</caption>
        <colgroup>
          <col style={{ width: 44 }} />
          <col style={{ width: 220 }} />
          <col />
          {hidden.has('num') ? null : <col style={{ width: 156 }} />}
          {hidden.has('fecha') ? null : <col style={{ width: 108 }} />}
          <col style={{ width: 136 }} />
          {hidden.has('conf') ? null : <col style={{ width: 104 }} />}
          <col style={{ width: 132 }} />
          <col style={{ width: 80 }} />
        </colgroup>
        <thead className="sticky top-0 z-10 bg-surface-alt">
          <tr>
            <th className={`${TH} pl-4 pr-0`}>
              <input
                type="checkbox"
                aria-label="Seleccionar todos los documentos que se pueden exportar"
                className="size-4 accent-primary"
                disabled={exportable.length === 0}
                checked={allOn}
                ref={(el) => {
                  if (el) el.indeterminate = someOn;
                }}
                onChange={(ev) => onToggleAll(ev.target.checked)}
              />
            </th>
            <th scope="col" className={TH}>Documento</th>
            <th scope="col" className={TH}>Proveedor</th>
            {hidden.has('num') ? null : <th scope="col" className={TH}>Número</th>}
            {hidden.has('fecha') ? null : <th scope="col" className={TH}>Fecha</th>}
            <th scope="col" className={`${TH} text-right`}>Total</th>
            {hidden.has('conf') ? null : <th scope="col" className={`${TH} text-right`}>Confianza</th>}
            <th scope="col" className={TH}>Estado</th>
            <th scope="col" className={TH}>
              <span className="sr-only">Alertas</span>
              <TriangleAlert className="size-4" aria-hidden="true" />
            </th>
          </tr>
        </thead>
        <tbody>
          {start > 0 ? (
            <tr aria-hidden="true" style={{ height: start * ROW_PX }}>
              <td colSpan={colSpan} />
            </tr>
          ) : null}
          {rows.map((doc) => {
            const status = statusOf(doc);
            const source = doc.source as DocumentSource;
            const SourceIcon = SOURCE_ICON[source] ?? Upload;
            const isSelected = selected.has(doc.id);
            const number = numberOf(doc);
            return (
              <tr
                key={doc.id}
                data-testid={`arconte-row-${doc.code}`}
                className={[
                  'cursor-pointer hover:bg-surface-alt/60',
                  isSelected ? 'bg-primary-soft/50' : fresh.has(doc.id) ? 'bg-primary-soft/55' : '',
                ].join(' ')}
                onMouseEnter={() => {
                  void queryClient.prefetchQuery({
                    queryKey: ['arconte', 'document', doc.id],
                    queryFn: ({ signal }) => arconteDocuments.get(doc.id, signal),
                  });
                }}
                onClick={(ev) => {
                  const target = ev.target as HTMLElement;
                  if (target.closest('input,a,button')) return;
                  router.push(documentHref(doc.id));
                }}
              >
                <td className={`${TD} pl-4 pr-0`}>
                  {isExportable(doc) ? (
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      aria-label={`Seleccionar ${doc.code} para exportar`}
                      checked={isSelected}
                      onChange={(ev) => onToggle(doc.id, ev.target.checked)}
                    />
                  ) : null}
                </td>
                <td className={TD}>
                  <Link
                    href={documentHref(doc.id)}
                    title={`Abrir ${doc.code}`}
                    className="block font-semibold text-primary hover:underline"
                  >
                    {doc.code}
                    {doc.qrStatus === 'verified' ? (
                      <span
                        role="img"
                        aria-label="Verificado: coincide con el código impreso en el documento"
                        title="Verificado: coincide con el código impreso en el documento"
                        className="ml-1 inline-flex align-[-3px] text-status-success"
                      >
                        <CircleCheck className="size-4" />
                      </span>
                    ) : null}
                  </Link>
                  <span
                    className="flex items-center gap-1 overflow-hidden text-xs leading-4 text-text-muted"
                    title={`Origen: ${SOURCE_LABEL[source] ?? doc.source}`}
                  >
                    <SourceIcon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate" title={doc.fileName}>{doc.fileName}</span>
                  </span>
                </td>
                <td className={TD}><SupplierCell doc={doc} /></td>
                {hidden.has('num') ? null : (
                  <td className={TD}>
                    {number ? (
                      <>
                        <span className="font-mono text-[13px]">{number}</span>
                        <span className="block truncate text-xs leading-4 text-text-muted">
                          {DOCUMENT_TYPE_LABEL[doc.documentType ?? ''] ?? ''}
                        </span>
                      </>
                    ) : doc.documentType ? (
                      DOCUMENT_TYPE_LABEL[doc.documentType] ?? doc.documentType
                    ) : (
                      <span className="text-text-muted">—</span>
                    )}
                  </td>
                )}
                {hidden.has('fecha') ? null : (
                  <td className={TD}>
                    {doc.issueDate ? isoToDmy(doc.issueDate) : <span className="text-text-muted">—</span>}
                  </td>
                )}
                <td className={`${TD} text-right tabular-nums`}>
                  {doc.totalAmount ? (
                    <b className="font-semibold">{formatMoney(doc.totalAmount, doc.currency)}</b>
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </td>
                {hidden.has('conf') ? null : (
                  <td className={`${TD} text-right`}><ConfidenceCell doc={doc} threshold={threshold} /></td>
                )}
                <td className={TD}>
                  <StatusBadge status={STATUS_TONE[status] ?? 'neutral'} className="gap-1.5">
                    {status === 'processing' ? <Pulse /> : null}
                    {STATUS_LABEL[status] ?? doc.status}
                  </StatusBadge>
                  {status === 'error' && doc.errorMessage ? (
                    <span className="block truncate text-xs leading-4 text-status-danger" title={doc.errorMessage}>
                      {doc.errorMessage}
                    </span>
                  ) : null}
                </td>
                <td className={TD}><AlertCell doc={doc} /></td>
              </tr>
            );
          })}
          {end < docs.length ? (
            <tr aria-hidden="true" style={{ height: (docs.length - end) * ROW_PX }}>
              <td colSpan={colSpan} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
