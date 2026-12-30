'use client';

import React, { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import type { LabCurrentInstructionsDto, LabInstructionsDto, LabPublishedDto, LabPublishRequest } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { formatBusinessDate } from '@/core/modules/arconte/lib/format';
import { SetupFilter, SetupList, SetupRowCard, SetupRowMenu, setupBtn, setupRowLink } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { INSTRUCTIONS_KEY, instructions } from './api';
import { diffRules, summarizeRules } from './instructionsDiff';
import { publishedNotice, PublishWindow } from './publish';
import { chipStyle, verdictLabel } from './verdict';

/**
 * A version, or a row with none: the originals, the rules in force whose version is not listed, or
 * «Las de hoy» of a server that knows nothing of publishing. With `old`, a text published before
 * that no other row offers.
 */
type Row = { id: string; version?: LabInstructionsDto; old?: LabPublishedDto; inForce: boolean };

/** What going back would put in force. */
type Back = { title: string; label: string; body: LabPublishRequest; rules: string; notice: string };

/** A server that knows nothing of publishing says only `rules`. */
function rowsOf(current: LabCurrentInstructionsDto, versions: LabInstructionsDto[]): Row[] {
  const plain = (all: LabInstructionsDto[]): Row[] => all.map((v) => ({ id: v.id, version: v, inForce: false }));
  if (typeof current.originals !== 'boolean' || current.originals) {
    return [{ id: 'hoy', inForce: true }, ...plain(versions)];
  }
  const used = versions.find((v) => v.id === current.instructionsId);
  return [
    { id: used?.id ?? 'hoy', version: used, inForce: true },
    { id: 'originales', inForce: false },
    ...plain(versions.filter((v) => v !== used)),
  ];
}

export function LabInstructionsList({
  canPublish,
  notice,
  onNotice,
  onOpen,
  onOpenTest,
}: {
  /** The grant to publish and go back. */
  canPublish: boolean;
  notice: string | null;
  onNotice: (next: string | null) => void;
  onOpen: (id: string) => void;
  onOpenTest: (testId: string) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [shown, setShown] = useState('');
  const [asking, setAsking] = useState<LabInstructionsDto | null>(null);
  const [back, setBack] = useState<Back | null>(null);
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

  const current = list.data?.current;
  const versions = list.data?.versions ?? [];
  const publishing = typeof current?.originals === 'boolean';
  const rows: Row[] = !current
    ? []
    : deleted
      ? versions.map((v) => ({ id: v.id, version: v, inForce: false }))
      : [
          ...rowsOf(current, versions),
          // A server that does not send them offers none.
          ...(publishing ? (list.data?.earlier ?? []) : []).map(
            (old): Row => ({ id: old.publicationId, old, inForce: false }),
          ),
        ];

  const nameOf = (row: Row) => {
    if (row.old) return row.old.name;
    if (row.version) return row.version.name;
    if (!publishing) return 'Las de hoy';
    return row.inForce && !current!.originals ? current!.name! : 'Las originales';
  };
  const title = (row: Row) =>
    // An earlier text has no version to open.
    deleted || row.old ? (
      <span className="font-semibold text-text-main [overflow-wrap:anywhere]">{nameOf(row)}</span>
    ) : (
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          className={`${setupRowLink} whitespace-normal! [overflow-wrap:anywhere]`}
          // With no version of its own, what is in force is read as «hoy».
          onClick={() => onOpen(row.version?.id ?? (row.inForce ? 'hoy' : 'originales'))}
        >
          {nameOf(row)}
        </button>
        {row.inForce ? (
          <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
            En uso
          </span>
        ) : null}
      </span>
    );
  const publishedLine = (at: string, by: string) => `Publicada el ${formatBusinessDate(at)} por ${by}`;
  /** Since when and by whom, under the one in force and the earlier ones. */
  const since = (row: Row) => {
    if (row.old) return [publishedLine(row.old.publishedAt, row.old.publishedBy)];
    // The originals never published say nothing.
    if (!row.inForce || !current?.since || !current.publishedBy) return [];
    return [
      publishedLine(current.since, current.publishedBy),
      ...(current.editedSince ? ['Tiene cambios sin publicar'] : []),
    ];
  };
  const changes = (row: Row) => {
    // The one in force is told apart from the originals, the others from the one in force.
    if (row.inForce && publishing && !current!.originals) {
      const told = summarizeRules(diffRules(current!.originalRules, current!.rules));
      return told === 'Igual a las de hoy' ? 'Igual a las originales' : told;
    }
    const rules = row.old?.rules ?? row.version?.rules;
    return rules === undefined ? '—' : summarizeRules(diffRules(current!.rules, rules));
  };
  const lastTest = (row: Row) => {
    if (!row.version) return '—';
    const test = row.version.lastTest;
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
  const edited = (row: Row) => (row.version ? formatBusinessDate(row.version.updatedAt) : '—');
  const goBack = (row: Row) => {
    if (!canPublish || !publishing || deleted || row.inForce) return null;
    const published = row.old ?? row.version?.published;
    if (row.version && !published) return null;
    const label = published ? 'Volver a esta' : 'Volver a estas';
    return (
      <button
        type="button"
        className={setupBtn}
        onClick={() => {
          onNotice(null);
          setBack(
            published
              ? {
                  title: `¿Volver a «${published.name}»?`,
                  label,
                  body: { publicationId: published.publicationId },
                  rules: published.rules,
                  notice: publishedNotice(published.name),
                }
              : {
                  title: '¿Volver a las originales?',
                  label,
                  body: { originals: true },
                  rules: current!.originalRules,
                  notice: 'Arconte ya lee con las originales.',
                },
          );
        }}
      >
        {label}
      </button>
    );
  };
  const action = (row: Row) => {
    const version = row.version;
    if (deleted) {
      return (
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
      );
    }
    // Arconte reads with the one in force: it cannot be deleted.
    return version && !row.inForce && !version.inUse ? (
      <SetupRowMenu
        label={version.name}
        items={[{ label: 'Eliminar', icon: Trash2, onSelect: () => setAsking(version) }]}
      />
    ) : null;
  };

  const columns: DataTableColumn<Row>[] = [
    {
      key: 'version',
      header: 'Versión',
      minWidth: 180,
      rowHeader: true,
      cell: (r) => (
        <div className="whitespace-normal">
          {title(r)}
          {since(r).map((line) => (
            <span key={line} className="block font-normal text-text-muted">
              {line}
            </span>
          ))}
        </div>
      ),
    },
    { key: 'changes', header: 'Qué cambia', minWidth: 180, cell: (r) => <span className="whitespace-normal">{changes(r)}</span> },
    { key: 'test', header: 'Última prueba', width: 230, cell: lastTest },
    { key: 'edited', header: 'Editada', width: 120, cell: edited },
    {
      key: 'actions',
      header: 'Acciones',
      width: deleted ? 150 : canPublish && publishing ? 200 : 120,
      cell: (r) => (
        <div className="flex items-center gap-2">
          {goBack(r)}
          {action(r)}
        </div>
      ),
    },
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
                  lines={[
                    ...since(r),
                    ...(r.version || r.old || (r.inForce && publishing && !current!.originals)
                      ? [changes(r)]
                      : []),
                    ...(r.version ? [lastTest(r), `Editada ${edited(r)}`] : []),
                    goBack(r),
                    deleted ? action(r) : null,
                  ]}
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
      {back && current ? (
        <PublishWindow
          title={back.title}
          confirmLabel={back.label}
          body={back.body}
          current={current.rules}
          next={back.rules}
          onDone={() => {
            setBack(null);
            onNotice(back.notice);
          }}
          onClose={(refused) => {
            setBack(null);
            if (refused) void list.refetch();
          }}
        />
      ) : null}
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
