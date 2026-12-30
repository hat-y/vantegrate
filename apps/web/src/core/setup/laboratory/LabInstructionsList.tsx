'use client';

import React, { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import type { LabInstructionsDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { formatBusinessDate } from '@/core/modules/arconte/lib/format';
import { SetupFilter, SetupList, SetupRowCard, SetupRowMenu, setupBtn, setupRowLink } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { INSTRUCTIONS_KEY, instructions } from './api';
import { diffRules, summarizeRules } from './instructionsDiff';
import { chipStyle, verdictLabel } from './verdict';

/** The rules Arconte reads with today, or a version of them. */
type Row = { id: 'hoy' } | LabInstructionsDto;

const isVersion = (row: Row): row is LabInstructionsDto => row.id !== 'hoy';

export function LabInstructionsList({
  notice,
  onNotice,
  onOpen,
  onOpenTest,
}: {
  notice: string | null;
  onNotice: (next: string | null) => void;
  onOpen: (id: string) => void;
  onOpenTest: (testId: string) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [shown, setShown] = useState('');
  const [asking, setAsking] = useState<LabInstructionsDto | null>(null);
  const deleted = shown === 'deleted';
  const list = useQuery({
    queryKey: [...INSTRUCTIONS_KEY, deleted],
    queryFn: () => instructions.list(deleted),
    retry: false,
  });
  const act = useMutation({
    mutationFn: async (run: () => Promise<string>) => run(),
    onMutate: () => onNotice(null),
    onSuccess: async (done) => {
      onNotice(done);
      await client.invalidateQueries({ queryKey: INSTRUCTIONS_KEY });
    },
  });

  const current = list.data?.current.rules ?? '';
  const versions = list.data?.versions ?? [];
  const rows: Row[] = deleted ? versions : [{ id: 'hoy' }, ...versions];

  const title = (row: Row) =>
    !isVersion(row) ? (
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" className={setupRowLink} onClick={() => onOpen('hoy')}>
          Las de hoy
        </button>
        <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
          En uso
        </span>
      </span>
    ) : deleted ? (
      <span className="font-semibold text-text-main [overflow-wrap:anywhere]">{row.name}</span>
    ) : (
      <button
        type="button"
        className={`${setupRowLink} whitespace-normal! [overflow-wrap:anywhere]`}
        onClick={() => onOpen(row.id)}
      >
        {row.name}
      </button>
    );
  const changes = (row: Row) => (isVersion(row) ? summarizeRules(diffRules(current, row.rules)) : '—');
  const lastTest = (row: Row) => {
    if (!isVersion(row)) return '—';
    const test = row.lastTest;
    if (!test) return 'Sin probar';
    return (
      <button
        type="button"
        className="inline-flex min-h-11 items-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-6"
        onClick={() => onOpenTest(test.id)}
      >
        <span className={chipStyle(test.verdict)}>{test.verdict ? verdictLabel(test.verdict) : 'En curso'}</span>
      </button>
    );
  };
  const edited = (row: Row) => (isVersion(row) ? formatBusinessDate(row.updatedAt) : '—');
  const action = (row: Row) => {
    if (!isVersion(row)) return null;
    return deleted ? (
      <button
        type="button"
        className={setupBtn}
        disabled={act.isPending}
        onClick={() =>
          act.mutate(async () => {
            await instructions.restore(row.id);
            return 'Versión recuperada.';
          })
        }
      >
        Recuperar
      </button>
    ) : (
      <SetupRowMenu
        label={row.name}
        items={[{ label: 'Eliminar', icon: Trash2, onSelect: () => setAsking(row) }]}
      />
    );
  };

  const columns: DataTableColumn<Row>[] = [
    { key: 'version', header: 'Versión', minWidth: 180, rowHeader: true, cell: (r) => <div className="whitespace-normal">{title(r)}</div> },
    { key: 'changes', header: 'Qué cambia', minWidth: 180, cell: (r) => <span className="whitespace-normal">{changes(r)}</span> },
    { key: 'test', header: 'Última prueba', width: 190, cell: lastTest },
    { key: 'edited', header: 'Editada', width: 120, cell: edited },
    { key: 'actions', header: 'Acciones', width: deleted ? 150 : 120, cell: action },
  ];

  return (
    <div className="space-y-3">
      {notice ? (
        <p role="status" className="text-sm text-text-main">
          {notice}
        </p>
      ) : null}
      {act.error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {userMessage(act.error, 'No se pudo hacer el cambio. Intentá de nuevo.')}
        </p>
      ) : null}
      {list.isError && !list.data ? (
        <LoadFailure
          message={userMessage(list.error, 'No se pudieron cargar las instrucciones.')}
          busy={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <SetupList
          label={deleted ? 'Instrucciones eliminadas' : 'Instrucciones'}
          filters={
            <SetupFilter
              id={`${id}-shown`}
              label="Ver"
              value={shown}
              onChange={(next) => {
                setShown(next);
                onNotice(null);
                act.reset();
              }}
              options={[
                { value: '', label: 'Versiones' },
                { value: 'deleted', label: 'Eliminadas' },
              ]}
            />
          }
        >
          {list.data ? (
            <DataTable
              rows={rows}
              columns={columns}
              rowKey={(r) => r.id}
              ariaLabel={deleted ? 'Instrucciones eliminadas' : 'Instrucciones'}
              emptyTitle="No hay versiones eliminadas"
              renderMobileCard={(r) => (
                <SetupRowCard
                  title={title(r)}
                  lines={
                    isVersion(r)
                      ? [changes(r), lastTest(r), `Editada ${edited(r)}`, deleted ? action(r) : null]
                      : []
                  }
                  aside={deleted ? undefined : action(r)}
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
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const gone = asking!;
          setAsking(null);
          act.mutate(async () => {
            await instructions.remove(gone.id);
            return 'Versión eliminada.';
          });
        }}
        title={`¿Eliminar «${asking?.name}»?`}
        description="La podés recuperar desde Eliminadas."
        message={null}
        confirmLabel="Eliminar"
        destructive
      />
    </div>
  );
}
