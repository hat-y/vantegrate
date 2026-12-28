'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCaseDto, LabCaseGroup } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { fold, formatMoney, isoToDmy } from '@/core/modules/arconte/lib/format';
import { SetupFilter, SetupList, SetupRowCard, SetupSearch, setupBtn, setupRowLink } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CASES_KEY, cases, reviews } from './api';
import { GROUP_LABEL, GroupHelp, GroupModal, movedToo, othersMoved } from './GroupModal';
import { PendingReviews } from './PendingReviews';
import { voucherOf } from './values';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const nameOf = (c: LabCaseDto) => c.supplierName || c.supplierTaxId || c.fileName;

const correctedOf = ({ corrected }: LabCaseDto) =>
  typeof corrected !== 'number' ? 'Sin lectura' : corrected === 0 ? 'Nada' : plural(corrected, 'dato', 'datos');

const originOf = (c: LabCaseDto) => (c.origin === 'document' ? 'De Arconte' : 'Subido');

const totalOf = (c: LabCaseDto) => formatMoney(c.totalAmount, c.currency);

/** The cases of the company: what the agent is measured with. */
export function LabCasesList({
  notice,
  onNotice,
  onOpen,
  onReview,
  onTry,
}: {
  notice: string | null;
  onNotice: (next: string | null) => void;
  onOpen: (id: string) => void;
  onReview: (id: string) => void;
  /** Absent for who may not call a model. */
  onTry?: (ids: string[]) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [q, setQ] = useState('');
  const [group, setGroup] = useState('');
  const [shown, setShown] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<'group' | 'delete' | null>(null);
  const deleted = shown === 'deleted';
  // What was done is said above the lists, and whoever acted far below is taken there.
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice) said.current?.scrollIntoView?.({ block: 'nearest' });
  }, [notice]);
  const list = useQuery({ queryKey: [...CASES_KEY, deleted], queryFn: () => cases.list(deleted), retry: false });

  const rows = (list.data?.cases ?? []).filter(
    (c) =>
      (!group || c.group === group) &&
      fold([nameOf(c), c.supplierTaxId, voucherOf(c), c.fileName].join(' ')).includes(fold(q.trim())),
  );
  // Only what is on screen is acted on.
  const ids = rows.filter((c) => picked.has(c.id)).map((c) => c.id);

  const act = useMutation({
    mutationFn: async (run: () => Promise<string>) => run(),
    onMutate: () => onNotice(null),
    onSuccess: async (done) => {
      setAsking(null);
      setPicked(new Set());
      onNotice(done);
      await client.invalidateQueries({ queryKey: CASES_KEY });
    },
  });
  const failure = act.error ? userMessage(act.error, 'No se pudo hacer el cambio. Intentá de nuevo.') : null;

  const toggle = (key: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const restore = (c: LabCaseDto) =>
    act.mutate(async () => {
      const { changed, alsoChanged } = await cases.restore([c.id]);
      if (changed === 0) return 'Ese caso ya no está en Eliminados.';
      // Recovering can change its group, and the answer does not say which one it is.
      const now = await cases.get(c.id).catch(() => null);
      const where = now ? ` en «${GROUP_LABEL[now.summary.group]}»` : '';
      return `Caso recuperado${where}.${othersMoved(alsoChanged)}`;
    });

  const restoreReview = (reviewId: string) =>
    act.mutate(async () => {
      const { changed } = await reviews.restore([reviewId]);
      return changed === 0 ? 'Ese caso ya no está en Eliminados.' : 'Recuperado en «Por revisar».';
    });

  const title = (c: LabCaseDto) => (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {deleted ? (
        <span className="font-semibold [overflow-wrap:anywhere]">{nameOf(c)}</span>
      ) : (
        <button type="button" className={`${setupRowLink} whitespace-normal! [overflow-wrap:anywhere]`} onClick={() => onOpen(c.id)}>
          {nameOf(c)}
        </button>
      )}
      {c.severe ? (
        <span className="rounded-full border border-status-danger/30 bg-status-danger-soft px-2 py-0.5 text-xs font-semibold text-status-danger">
          Grave
        </span>
      ) : null}
    </span>
  );
  const under = (c: LabCaseDto) =>
    [voucherOf(c), c.copies > 1 ? `${c.copies} copias` : null].filter(Boolean).join(' · ');
  const recover = (c: LabCaseDto) => (
    <button type="button" className={setupBtn} disabled={act.isPending} onClick={() => restore(c)}>
      Recuperar
    </button>
  );

  const columns: DataTableColumn<LabCaseDto>[] = [
    {
      key: 'case',
      header: 'Caso',
      minWidth: 180,
      rowHeader: true,
      cell: (c) => (
        <div className="whitespace-normal">
          {title(c)}
          <span className="block text-text-muted">{under(c)}</span>
        </div>
      ),
    },
    { key: 'issued', header: 'Emisión', width: 110, cell: (c) => isoToDmy(c.issueDate) },
    { key: 'total', header: 'Total', width: 110, align: 'right', cell: totalOf },
    { key: 'group', header: 'Grupo', width: 125, cell: (c) => GROUP_LABEL[c.group] },
    { key: 'origin', header: 'De dónde salió', headerNode: <span className="block whitespace-normal">De dónde salió</span>, width: 100, cell: originOf },
    { key: 'corrected', header: 'Corregido', width: 115, cell: correctedOf },
    ...(deleted ? [{ key: 'actions', header: 'Acciones', minWidth: 140, cell: recover }] : []),
  ];

  const invoices = list.data?.cases.length
    ? `${plural(list.data.improveInvoices, 'factura', 'facturas')} para mejorar y ${plural(list.data.reservedInvoices, 'reservada', 'reservadas')}`
    : undefined;
  // With nothing uploaded yet there is nothing to explain.
  const explain = !!invoices || !!(list.data && list.data.toReview + list.data.reading > 0);

  return (
    <div className="space-y-3">
      {notice ? (
        <p ref={said} role="status" className="scroll-mt-24 text-sm text-text-main">
          {notice}
        </p>
      ) : null}
      {explain && !deleted ? (
        <div className="space-y-1">
          {invoices ? <p className="text-sm font-semibold text-text-main">{invoices}</p> : null}
          <GroupHelp />
        </div>
      ) : null}
      <PendingReviews deleted={deleted} busy={act.isPending} onOpen={onReview} onRestore={restoreReview} />
      {failure && !asking ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {failure}
        </p>
      ) : null}
      {list.isError ? (
        <LoadFailure
          message={userMessage(list.error, 'No se pudieron cargar los casos.')}
          busy={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <SetupList
          label="Casos"
          count={list.data ? plural(rows.length, 'caso', 'casos') : undefined}
          filters={
            <>
              <SetupSearch id={`${id}-q`} label="Buscar un caso" placeholder="Buscar un caso" value={q} onChange={setQ} />
              <SetupFilter
                id={`${id}-group`}
                label="Grupo"
                value={group}
                onChange={setGroup}
                options={[
                  { value: '', label: 'Todos' },
                  { value: 'improve', label: 'Para mejorar' },
                  { value: 'reserved', label: 'Reservados' },
                ]}
              />
              <SetupFilter
                id={`${id}-shown`}
                label="Ver"
                value={shown}
                onChange={(next) => {
                  setShown(next);
                  setPicked(new Set());
                  onNotice(null);
                  act.reset();
                }}
                options={[
                  { value: '', label: 'Casos' },
                  { value: 'deleted', label: 'Eliminados' },
                ]}
              />
            </>
          }
          bulk={
            !deleted && ids.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-surface-alt px-4 py-2 sm:px-5">
                <span className="mr-auto text-sm font-semibold text-text-main">
                  {plural(ids.length, 'elegido', 'elegidos')}
                </span>
                {onTry ? (
                  <button type="button" className={setupBtn} onClick={() => onTry(ids)}>
                    Probar estos
                  </button>
                ) : null}
                <button
                  type="button"
                  className={setupBtn}
                  onClick={() => {
                    act.reset();
                    setAsking('group');
                  }}
                >
                  Cambiar grupo
                </button>
                <button type="button" className={setupBtn} onClick={() => setAsking('delete')}>
                  Eliminar
                </button>
              </div>
            ) : undefined
          }
        >
          {list.data ? (
            <DataTable
              rows={rows}
              columns={columns}
              rowKey={(c) => c.id}
              ariaLabel={deleted ? 'Casos eliminados' : 'Casos'}
              emptyTitle={q || group ? 'Sin resultados' : deleted ? 'No hay casos eliminados' : 'Todavía no hay casos'}
              selection={
                deleted
                  ? undefined
                  : {
                      selectedIds: picked,
                      onToggleRow: toggle,
                      onToggleAll: (on) => setPicked(new Set(on ? rows.map((c) => c.id) : [])),
                      selectRowLabel: (c) => `Elegir ${nameOf(c)}`,
                      disabled: act.isPending,
                    }
              }
              renderMobileCard={(c, { selected }) => (
                <SetupRowCard
                  leading={
                    deleted ? undefined : (
                      <label className="grid size-11 place-items-center">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          aria-label={`Elegir ${nameOf(c)}`}
                          checked={selected}
                          disabled={act.isPending}
                          onChange={(e) => toggle(c.id, e.target.checked)}
                        />
                      </label>
                    )
                  }
                  title={title(c)}
                  lines={[
                    under(c),
                    [isoToDmy(c.issueDate), totalOf(c)].filter(Boolean).join(' · '),
                    `${GROUP_LABEL[c.group]} · ${originOf(c)} · Corregido: ${correctedOf(c)}`,
                    deleted ? recover(c) : null,
                  ]}
                />
              )}
            />
          ) : (
            <p aria-busy="true" className="px-5 py-4 text-sm text-text-muted">
              Cargando…
            </p>
          )}
        </SetupList>
      )}
      {asking === 'group' ? (
        <GroupModal
          initial={rows.find((c) => c.id === ids[0])?.group ?? ('improve' as LabCaseGroup)}
          busy={act.isPending}
          error={failure}
          onClose={() => setAsking(null)}
          onChange={(next) => act.mutate(async () => movedToo((await cases.group(ids, next)).alsoChanged))}
        />
      ) : null}
      <ConfirmDialog
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          act.mutate(async () => {
            const { changed } = await cases.remove(ids);
            return changed === 1 ? 'Caso eliminado.' : `${changed} casos eliminados.`;
          });
        }}
        title={`¿Eliminar ${plural(ids.length, 'caso', 'casos')}?`}
        description="Dejan de usarse en las pruebas nuevas. Los podés recuperar desde Eliminados."
        message={null}
        confirmLabel="Eliminar"
        destructive
      />
    </div>
  );
}
