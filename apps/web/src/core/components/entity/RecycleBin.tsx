// ---------------------------------------------------------------------------
// RecycleBin.tsx — "Papelera de reciclaje" of one object list (D66, L183).
//
// Salesforce default: a bin per object with the deleted rows and Restaurar.
// Rows come from GET .../records?deleted=true (offset, newest deletion first;
// the backend applies the restore rules, so a user sees what they can
// restore). The detail of a deleted record stays a 404.
// ---------------------------------------------------------------------------

import React from 'react';
import Link from 'next/link';
import { listRecords } from '@/core/lib/customObjectsClient';
import type { RecordListOffsetEnvelope } from '@/core/types/customObjects';
import { pluralLabelEs, type ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import PageHeader from '@/core/components/ui/PageHeader';
import Pagination from './Pagination';
import RecycleBinTable, { type RecycleBinRow } from './RecycleBinTable';

export interface RecycleBinProps {
  objectKey: string;
  slug: string;
  page: number;
  pageSize: number;
  /** The URL params to keep when paging (`bin=1` included). */
  viewParams: URLSearchParams;
  objectLabels?: ObjectLabelInfo;
  canDelete: boolean;
}

const DEFAULT_PAGE_SIZE = 20;

export function formatDeletedAt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(d);
}

function pageHref(params: URLSearchParams, page: number, pageSize: number): string {
  const next = new URLSearchParams(params);
  next.set('bin', '1');
  if (page > 1) next.set('page', String(page));
  else next.delete('page');
  if (pageSize !== DEFAULT_PAGE_SIZE) next.set('pageSize', String(pageSize));
  else next.delete('pageSize');
  return `?${next.toString()}`;
}

export default async function RecycleBin({
  objectKey,
  slug,
  page,
  pageSize,
  viewParams,
  objectLabels,
  canDelete,
}: RecycleBinProps) {
  const plural = pluralLabelEs(objectKey, objectLabels);
  const header = (
    <PageHeader
      title={`Papelera de reciclaje · ${plural}`}
      actions={
        <Link
          href={`/sellium/${slug}`}
          data-testid="recycle-bin-back"
          className="inline-flex h-11 items-center rounded-md border border-border-subtle bg-surface px-3 text-sm font-semibold text-text-main hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-9"
        >
          Volver a {plural}
        </Link>
      }
    />
  );

  if (!canDelete) {
    return (
      <div className="space-y-5" data-testid="recycle-bin">
        {header}
        <p data-testid="recycle-bin-forbidden" className="text-sm text-text-muted">
          No tenés permiso para ver la papelera de {plural.toLowerCase()}.
        </p>
      </div>
    );
  }

  const result = (await listRecords({
    apiName: objectKey,
    page,
    pageSize,
    legacy: 'offset',
    deleted: true,
  })) as RecordListOffsetEnvelope;
  const rows: RecycleBinRow[] = result.items.map((record) => {
    const data = (record.data ?? {}) as Record<string, unknown>;
    const name = data.Name ?? data.name;
    return {
      id: record.id,
      name: typeof name === 'string' && name.trim() ? name : record.id,
      deletedAtLabel: formatDeletedAt(record.deletedAt),
    };
  });
  const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));

  return (
    <div className="space-y-5" data-testid="recycle-bin">
      {header}
      <div className="rounded-xl border border-border-subtle bg-surface shadow-card overflow-hidden">
        <RecycleBinTable objectKey={objectKey} rows={rows} />
        {rows.length > 0 ? (
          <Pagination
            apiName={objectKey} /* arch-guard-exempt: forwards the generic object key, no per-object branching */
            prevHref={page > 1 ? pageHref(viewParams, page - 1, pageSize) : null}
            nextHref={page < totalPages ? pageHref(viewParams, page + 1, pageSize) : null}
            itemCount={rows.length}
            pageSize={pageSize}
            mode="legacy"
            currentPage={result.page}
            totalPages={totalPages}
            total={result.total}
            noun={{ one: 'registro eliminado', other: 'registros eliminados' }}
            countTestId="recycle-bin-total"
          />
        ) : null}
      </div>
    </div>
  );
}
