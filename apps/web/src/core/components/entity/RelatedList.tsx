// arch-guard-exempt-file: pre-existing per-object URL fragment `/sellium/products/${id}` for the Pedido → Productos related list; PR5a does not own this debt.
'use client';

// ---------------------------------------------------------------------------
// RelatedList.tsx — generic Salesforce-style related list table (core).
//
// One child relationship → one compact table. Metadata-driven columns; no
// per-object branching. "Ver todos" deep-links to the child list filtered by
// the parent foreign key. Row actions (edit/delete) are injected by the
// custom layer so core stays free of EntityFormModal.
// ---------------------------------------------------------------------------

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import type { RecordEnvelope } from '@/core/types/customObjects';
import type {
  RelatedListColumn,
  RelatedListPayload,
} from '@/core/lib/registry/relatedLists.types';
import { RELATED_LIST_PAGE_SIZE } from '@/core/lib/registry/relatedLists.types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { MONEY_CENTS_FIELDS } from '@/core/lib/registry/defaultListColumns';
import { formatMoneyCents } from './FieldView';
import { currencyWord, formatCents } from '@/core/lib/money';
import { LOOKUP_FAILED, LOOKUP_NAMELESS } from '@/core/lib/registry/lookupNames';
import { RECORD_PAGE_SLUGS, objectHasRecordPage } from '@/core/lib/registry/recordPages';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { statusVariant } from '@/core/components/ui/statusVariant';
import { humanizePicklistValue } from '@/core/lib/registry/picklistLabels';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';
import {
  asLookupIds,
  formatLookupQtyLabel,
  lineQtyByLookupId,
  readRecordField,
  relatedNameCell,
  scalarCellValue,
} from '@/core/lib/registry/relatedListValues';
import RelatedListCreateButton from './RelatedListCreateButton';
import OrderItemCreateButton from './OrderItemCreateButton';

/** The total of an order; an old one that mixes currencies has one per currency, never a sum. */
export function OrderTotals({ totals }: { totals: NonNullable<RelatedListPayload['totals']> }) {
  const mixed = totals.length > 1;
  return (
    <div role="group" aria-label="Total del pedido" className="border-t border-border-subtle px-5 py-3 text-sm">
      <dl className="space-y-1">
        {totals.map((t) => (
          <div key={t.currency} className="flex justify-end gap-3">
            <dt className="text-text-muted">{mixed ? `Total en ${currencyWord(t.currency)}` : 'Total'}</dt>
            <dd className="min-w-32 text-right font-bold tabular-nums text-text-main">
              {formatCents(t.totalCents, t.currency)}
            </dd>
          </div>
        ))}
      </dl>
      {mixed ? (
        <p className="mt-1 text-right text-text-muted">
          Este pedido mezcla monedas: cada total va por separado y no se suman.
        </p>
      ) : null}
    </div>
  );
}

export interface RelatedListProps {
  payload: RelatedListPayload;
  parentRecordId: string;
  /** Display label of the parent record for lookup prefills. */
  parentLabel?: string;
  /** Optional Salesforce-style overflow actions per row (edit / delete). */
  renderRowActions?: (record: RecordEnvelope) => ReactNode;
}

const LINK_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:rounded-sm';

function isNameColumn(apiName: string): boolean {
  return apiName === 'Name' || apiName === 'name';
}

function isStatusColumn(col: RelatedListColumn): boolean {
  return (
    col.apiName === 'status' ||
    col.apiName === 'Status' ||
    (col.kind === 'picklist' && col.apiName.toLowerCase() === 'status')
  );
}

function cellLabel(
  record: RecordEnvelope,
  col: RelatedListColumn,
  lookupLabels?: Record<string, Record<string, string>>,
  lookupIssues?: Record<string, Record<string, string>>,
): string {
  if (isNameColumn(col.apiName)) {
    const name = relatedNameCell(record, col.apiName);
    return name === record.id ? LOOKUP_NAMELESS : name;
  }
  const raw = scalarCellValue(record, col.apiName, col.kind);
  if (raw == null || raw === '') return '—';
  if (MONEY_CENTS_FIELDS.has(col.apiName)) {
    // A line of an order says what it was sold in.
    const currency = record.data?.currency;
    return typeof currency === 'string' && Number.isInteger(Number(raw))
      ? formatCents(Number(raw), currency)
      : formatMoneyCents(raw);
  }
  if (typeof raw === 'boolean') return raw ? 'Sí' : 'No';
  if (col.kind === 'lookup' || lookupLabels?.[col.apiName] != null) {
    const ids = asLookupIds(raw);
    if (ids.length === 0) return '—';
    const qtyById = lineQtyByLookupId(record, col.apiName);
    return ids
      .map((id) =>
        formatLookupQtyLabel(
          lookupLabels?.[col.apiName]?.[id] ?? lookupIssues?.[col.apiName]?.[id] ?? LOOKUP_FAILED,
          qtyById[id],
        ),
      )
      .join(', ');
  }
  if (typeof raw === 'object') return JSON.stringify(raw);
  const text = String(raw);
  if (col.options && col.options.length > 0) {
    return (
      col.options.find((o) => o.value === text)?.label ??
      humanizePicklistValue(text)
    );
  }
  if (isStatusColumn(col) || col.kind === 'picklist') {
    return humanizePicklistValue(text);
  }
  return text;
}

function RelatedCell({
  record,
  col,
  columns,
  slug,
  fields,
  lookupLabels,
  lookupIssues,
}: {
  record: RecordEnvelope;
  col: RelatedListColumn;
  columns: RelatedListColumn[];
  slug: string;
  fields: RelatedListPayload['fields'];
  lookupLabels?: Record<string, Record<string, string>>;
  lookupIssues?: Record<string, Record<string, string>>;
}) {
  const content = cellLabel(record, col, lookupLabels, lookupIssues);
  const primary =
    isNameColumn(col.apiName) || columns[0]?.apiName === col.apiName;

  if (isStatusColumn(col) && content !== '—') {
    const raw = String(readRecordField(record, col.apiName) ?? '');
    return (
      <StatusBadge status={statusVariant(raw)}>{content}</StatusBadge>
    );
  }

  if (col.kind === 'lookup' && content !== '—') {
    const ids = asLookupIds(scalarCellValue(record, col.apiName, 'lookup'));
    const field = fields.find((f) => f.apiName === col.apiName);
    const target = field ? resolveLookupTarget(field) : null;
    if (target && ids.length > 0) {
      const targetSlug = resolveEntitySlug({ apiName: target });
      const shown = ids.slice(0, 3);
      const extra = ids.length - shown.length;
      const qtyById = lineQtyByLookupId(record, col.apiName);
      return (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
          {shown.map((id) => {
            const name = lookupLabels?.[col.apiName]?.[id];
            const label = formatLookupQtyLabel(
              name ?? lookupIssues?.[col.apiName]?.[id] ?? LOOKUP_FAILED,
              qtyById[id],
            );
            if (!name || !objectHasRecordPage(target)) {
              return (
                <span key={id} className={name ? 'text-text-main' : 'text-text-muted'}>
                  {label}
                </span>
              );
            }
            return (
              <Link
                key={id}
                href={`/sellium/${targetSlug}/${id}`}
                className={`inline-flex items-center gap-1 max-w-[12rem] font-semibold text-primary hover:underline ${LINK_FOCUS}`}
                title={`Abrir ${label}`}
              >
                <span className="truncate">{label}</span>
                <ArrowUpRight className="size-3.5 shrink-0" aria-hidden strokeWidth={2.25} />
              </Link>
            );
          })}
          {extra > 0 ? (
            <span className="text-xs text-text-muted">+{extra}</span>
          ) : null}
        </span>
      );
    }
  }

  // An order line whose product has no name is not a link.
  if (primary && record.data?.unresolved) {
    return <span className="block max-w-[18rem] truncate text-text-muted">{content}</span>;
  }

  // A custom object has no record page: its row is named, not linked.
  if (primary && !Object.values(RECORD_PAGE_SLUGS).includes(slug)) {
    return <span className="block max-w-[18rem] truncate">{content}</span>;
  }

  if (primary) {
    const productIdRaw = readRecordField(record, 'productId');
    const productId = typeof productIdRaw === 'string' ? productIdRaw : '';
    const href =
      slug === 'products' && productId
        ? `/sellium/products/${productId}`
        : `/sellium/${slug}/${record.id}`;
    return (
      <Link
        href={href}
        className={`font-semibold text-primary hover:underline block max-w-[18rem] truncate ${LINK_FOCUS}`}
      >
        {content}
      </Link>
    );
  }

  return <span className="block max-w-[14rem] truncate">{content}</span>;
}

function RelatedListError({ message }: { message: string }) {
  const router = useRouter();
  return (
    <div
      className="px-5 py-10 text-center space-y-3"
      data-testid="related-list-error"
      role="alert"
    >
      <p className="text-sm text-status-danger">{message}</p>
      <button
        type="button"
        className={`inline-flex items-center min-h-11 sm:min-h-9 px-3 rounded-md text-xs font-semibold text-primary bg-primary-soft/60 hover:bg-primary-soft ${LINK_FOCUS}`}
        data-testid="related-list-retry"
        onClick={() => router.refresh()}
      >
        Reintentar
      </button>
    </div>
  );
}

export default function RelatedList({
  payload,
  parentRecordId,
  parentLabel,
  renderRowActions,
}: RelatedListProps) {
  const { definition, columns, items, total, fields, lookupLabels, lookupIssues, loadError } =
    payload;
  const viewAllParams = new URLSearchParams();
  viewAllParams.set(
    `filter[${definition.foreignKeyFieldApiName}]`,
    parentRecordId,
  );
  const viewAllHref = `/sellium/${definition.slug}?${viewAllParams.toString()}`;
  const countLabel = loadError
    ? '—'
    : total != null
      ? String(total)
      : items.length >= RELATED_LIST_PAGE_SIZE
        ? `${items.length}+`
        : String(items.length);
  const readOnly = definition.readOnly === true;
  const isOrderItems = definition.kind === 'order-items';
  const showActions = !readOnly && !isOrderItems && typeof renderRowActions === 'function';
  const truncated =
    items.length > 0 &&
    ((total != null && total > items.length) ||
      items.length >= RELATED_LIST_PAGE_SIZE);
  const tableColumns: DataTableColumn<RecordEnvelope>[] = [
    ...columns.map((col, index): DataTableColumn<RecordEnvelope> => ({
      key: col.apiName,
      header: col.label,
      align: col.kind === 'number' ? 'right' : 'left',
      width: isStatusColumn(col) ? 130 : undefined,
      minWidth: index === 0 ? 180 : 130,
      cell: (record) => (
        <RelatedCell
          record={record}
          col={col}
          columns={columns}
          slug={definition.slug}
          fields={fields}
          lookupLabels={lookupLabels}
          lookupIssues={lookupIssues}
        />
      ),
    })),
    ...(showActions
      ? [
          {
            key: '__actions',
            header: 'Acciones',
            headerNode: <span className="sr-only">Acciones</span>,
            width: 64,
            align: 'right' as const,
            cell: (record: RecordEnvelope) => renderRowActions(record),
          },
        ]
      : []),
  ];
  const titleId = `related-list-title-${definition.key.replace(/:/g, '-')}`;

  const createButton = isOrderItems ? (
    readOnly ? null : <OrderItemCreateButton
      orderId={parentRecordId}
      compact
      lookupOptions={payload.lookupOptions?.productId}
      currencies={payload.totals?.map((t) => t.currency)}
    />
  ) : (
    <RelatedListCreateButton
      childObjectApiName={definition.childObjectApiName}
      childSlug={definition.slug}
      childLabel={definition.label}
      childSingularLabel={definition.singularLabel}
      fields={fields}
      foreignKeyFieldApiName={definition.foreignKeyFieldApiName}
      parentRecordId={parentRecordId}
      parentLabel={parentLabel}
      lookupOptions={payload.lookupOptions}
      compact
    />
  );

  return (
    <section
      className="rounded-xl border border-border-subtle bg-surface overflow-hidden"
      data-testid="related-list"
      data-related-list-key={definition.key}
      aria-labelledby={titleId}
    >
      <div className="flex items-center justify-between gap-3 border-b border-border-subtle bg-surface-workspace/50 px-5 py-3">
        <h3
          id={titleId}
          className="font-display text-sm font-bold text-text-main tracking-tight min-w-0 inline-flex items-baseline gap-2"
        >
          <span className="truncate">{definition.label}</span>
          <span className="text-text-muted font-semibold tabular-nums font-sans shrink-0">
            ({countLabel})
          </span>
        </h3>
        <div className="flex items-center gap-2 shrink-0">
          {createButton}
          {isOrderItems ? null : (
            <Link
              href={viewAllHref}
              className={`inline-flex items-center min-h-11 sm:min-h-9 px-2 -mr-1 rounded-md text-xs font-semibold text-primary hover:bg-primary-soft/70 hover:underline ${LINK_FOCUS}`}
              data-testid="related-list-view-all"
              aria-label={`Ver todos los ${definition.label}`}
            >
              Ver todos
            </Link>
          )}
        </div>
      </div>

      {loadError ? (
        <RelatedListError message={loadError} />
      ) : items.length === 0 ? (
        <div
          className="px-5 py-10 text-center space-y-3"
          data-testid="related-list-empty"
        >
          <p className="text-sm text-text-muted">
            Todavía no hay {definition.label.toLocaleLowerCase('es')} vinculados
            a este registro.
          </p>
          <p className="text-xs text-text-muted">
            {isOrderItems && readOnly ? null : isOrderItems ? (
              <>
                Sumá el primero con{' '}
                <span className="font-semibold text-text-main">
                  Agregar producto
                </span>{' '}
                arriba.
              </>
            ) : (
              <>
                Creá el primero con{' '}
                <span className="font-semibold text-text-main">
                  Nuevo {definition.singularLabel}
                </span>{' '}
                arriba.
              </>
            )}
          </p>
        </div>
      ) : (
        <>
          <DataTable
            rows={items}
            columns={tableColumns}
            rowKey={(record) => record.id}
            ariaLabel={definition.label}
          />
          {isOrderItems && payload.totals?.length ? <OrderTotals totals={payload.totals} /> : null}
          {truncated ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-surface-alt/40 px-5 py-2.5"
              data-testid="related-list-truncated"
            >
              <p className="text-xs text-text-muted">
                {total != null
                  ? `Mostrando ${items.length} de ${total}`
                  : `Mostrando los primeros ${items.length}`}
              </p>
              <Link
                href={viewAllHref}
                className={`text-xs font-semibold text-primary hover:underline ${LINK_FOCUS}`}
              >
                Ver todos
              </Link>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
