'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LabNoReadingReason, LabReviewDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { formatNumber } from '@/core/modules/arconte/lib/format';
import { SetupList, SetupRowCard, setupBtn, setupRowLink } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CASES_KEY, POLL_MS, reviews } from './api';

export const NO_READING: Record<`${LabNoReadingReason}`, string> = {
  'cap-reached': 'No se leyó: se llegó al tope del mes.',
  'key-unavailable': 'No se leyó: la clave que paga no se puede usar.',
  failed: 'No se leyó: el modelo no contestó.',
  'not-understood': 'No se leyó: lo que contestó el modelo no se entiende.',
  cut: 'No se leyó: se cortó antes de guardarse.',
  'file-unavailable': 'No se leyó: no se pudo abrir el archivo.',
  cancelled: 'No se leyó: se eliminó antes de leerlo.',
};

export const isReading = (r: LabReviewDto) => r.state === 'reading';

const stateOf = (r: LabReviewDto) =>
  isReading(r) ? 'Leyendo…' : r.noReading ? NO_READING[r.noReading] : 'Lista para revisar';

const readOf = (r: LabReviewDto) =>
  [r.supplierName, r.documentNumber, r.totalAmount ? formatNumber(r.totalAmount, 2, 2) : null]
    .filter(Boolean)
    .join(' · ');

/** The uploaded files nobody confirmed yet; with `deleted`, the ones taken out. */
export function PendingReviews({
  deleted,
  busy,
  onOpen,
  onRestore,
}: {
  deleted: boolean;
  busy: boolean;
  onOpen: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const list = useQuery({
    queryKey: [...CASES_KEY, 'reviews', deleted],
    queryFn: () => reviews.list(deleted),
    retry: false,
    // Not asked while the page is hidden (`refetchIntervalInBackground` is off by default).
    refetchInterval: (query) => (!deleted && query.state.data?.reviews.some(isReading) ? POLL_MS : false),
  });
  if (list.isError && !list.data) {
    return (
      <LoadFailure
        message={userMessage(list.error, 'No se pudieron cargar los casos por revisar.')}
        busy={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    );
  }
  const rows = list.data?.reviews ?? [];
  if (rows.length === 0) return null;
  const name = (r: LabReviewDto) =>
    deleted ? (
      <span className="font-semibold [overflow-wrap:anywhere]">{r.fileName}</span>
    ) : (
      <button type="button" className={`${setupRowLink} whitespace-normal! [overflow-wrap:anywhere]`} onClick={() => onOpen(r.id)}>
        {r.fileName}
      </button>
    );
  const restore = (r: LabReviewDto) => (
    <button type="button" className={setupBtn} disabled={busy} onClick={() => onRestore(r.id)}>
      Recuperar
    </button>
  );
  const columns: DataTableColumn<LabReviewDto>[] = [
    {
      key: 'file',
      header: 'Archivo',
      minWidth: 220,
      rowHeader: true,
      cell: (r) => (
        <div className="whitespace-normal">
          {name(r)}
          <span className="block text-text-muted">{readOf(r)}</span>
        </div>
      ),
    },
    deleted
      ? { key: 'actions', header: 'Acciones', minWidth: 140, cell: restore }
      : { key: 'state', header: 'Estado', minWidth: 200, cell: (r) => <span className="whitespace-normal">{stateOf(r)}</span> },
  ];
  const title = deleted ? 'Por revisar eliminados' : `Por revisar (${rows.length})`;
  return (
    <SetupList id="por-revisar" title={title} hint={deleted ? undefined : 'No entran en las pruebas hasta que las confirmes.'}>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        ariaLabel="Por revisar"
        renderMobileCard={(r) => (
          <SetupRowCard title={name(r)} lines={[readOf(r), deleted ? restore(r) : stateOf(r)]} />
        )}
      />
    </SetupList>
  );
}
