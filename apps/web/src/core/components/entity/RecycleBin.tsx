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
import { listRecords } from '@/custom/lib/customObjectsClient';
import type { RecordListOffsetEnvelope } from '@/custom/types/customObjects';
import { pluralLabelEs, type ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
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
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="font-display text-2xl font-bold text-text-main tracking-tight">
        Papelera de reciclaje · {plural}
      </h1>
      <Link
        href={`/sellium/${slug}`}
        data-testid="recycle-bin-back"
        className="text-sm font-medium text-primary hover:underline"
      >
        Volver a {plural}
      </Link>
    </header>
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
          <>
            <Pagination
              apiName={objectKey} /* arch-guard-exempt: forwards the generic object key, no per-object branching */
              prevHref={page > 1 ? pageHref(viewParams, page - 1, pageSize) : null}
              nextHref={page < totalPages ? pageHref(viewParams, page + 1, pageSize) : null}
              itemCount={rows.length}
              pageSize={pageSize}
              mode="legacy"
              currentPage={result.page}
              totalPages={totalPages}
            />
            <p
              data-testid="recycle-bin-total"
              className="border-t border-border-subtle px-4 py-2 text-xs text-text-muted"
            >
              {`${result.total} ${result.total === 1 ? 'registro eliminado' : 'registros eliminados'}`}
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
