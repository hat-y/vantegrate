'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCaseDetailDto, LabCaseGroup } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { SaveBar, setupBtn, useUnsavedChangesGuard } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CASES_KEY, cases, fileUrl, FISCAL_KEY, FISCAL_QUERY } from './api';
import { CaseEditor } from './CaseEditor';
import { useCaseDraft, type CaseData, type Values } from './caseDraft';
import { DocumentView } from './document';
import { GROUP_LABEL, GroupModal, movedToo, othersMoved } from './GroupModal';
import { UNSAVED } from './LabNewCase';

function dataOf(detail: LabCaseDetailDto): CaseData {
  const pick = (member: 'value' | 'read'): Values =>
    Object.fromEntries(detail.fields.map((f) => [f.field, f[member] ?? null]));
  const known = !!detail.readModel;
  return {
    values: pick('value'),
    lines: detail.lines,
    read: known ? pick('read') : null,
    readLines: known ? detail.readLines : null,
  };
}

const sameData = (a: LabCaseDetailDto, b: LabCaseDetailDto) =>
  JSON.stringify([a.fields, a.lines, a.summary.severe]) === JSON.stringify([b.fields, b.lines, b.summary.severe]);

function Loaded({ initial, onDeleted }: { initial: LabCaseDetailDto; onDeleted: () => void }) {
  const client = useQueryClient();
  // What the person is editing over: replaced only when they save or ask for the current one.
  const [base, setBase] = useState(initial);
  const [severe, setSevere] = useState<boolean | null>(null);
  const [asking, setAsking] = useState<'group' | 'delete' | null>(null);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const draft = useCaseDraft(dataOf(base));
  const id = base.summary.id;
  const fiscal = useQuery({ queryKey: [...FISCAL_KEY, 'case', id], queryFn: () => cases.fiscalCode(id), ...FISCAL_QUERY });
  const isSevere = severe ?? base.summary.severe;
  const dirty = draft.dirty || isSevere !== base.summary.severe;
  const guard = useUnsavedChangesGuard(dirty && !deleted);

  const show = (next: LabCaseDetailDto) => {
    setBase(next);
    setSevere(null);
    setStale(false);
    draft.reset();
  };

  const save = useMutation({
    mutationFn: async () => {
      const fields = draft.changedFields();
      const lines = draft.changedLines();
      const changesSevere = isSevere !== base.summary.severe;
      if (fields.length === 0 && !lines && !changesSevere) return base;
      return cases.patch(id, {
        revision: base.revision,
        ...(fields.length > 0 ? { fields } : {}),
        ...(lines ? { lines } : {}),
        ...(changesSevere ? { severe: isSevere } : {}),
      });
    },
    onMutate: () => setNotice(null),
    onSuccess: async (next) => {
      const moved = next.summary.group !== base.summary.group;
      show(next);
      setNotice(
        `Cambios guardados.${moved ? ` Este caso pasó a «${GROUP_LABEL[next.summary.group]}».` : ''}${othersMoved(next.alsoMoved)}`,
      );
      await client.invalidateQueries({ queryKey: CASES_KEY });
    },
    onError: (err) => {
      if (!(err instanceof AdminApiError)) return;
      draft.setErrors(err.fieldErrors);
      if (err.code === 'LAB_CASE_CHANGED') setStale(true);
    },
  });
  const reload = useMutation({
    mutationFn: () => cases.get(id),
    onSuccess: (next) => {
      save.reset();
      show(next);
    },
  });
  const group = useMutation({
    mutationFn: async (next: LabCaseGroup) => ({ next, done: await cases.group([id], next) }),
    onSuccess: async ({ next, done }) => {
      setAsking(null);
      setNotice(movedToo(done.alsoChanged));
      setBase((current) => ({ ...current, summary: { ...current.summary, group: next } }));
      await client.invalidateQueries({ queryKey: CASES_KEY });
      // Take the new revision only if nothing that could be overwritten changed.
      const fresh = await cases.get(id).catch(() => null);
      if (fresh) setBase((current) => (sameData(current, fresh) ? fresh : current));
    },
  });
  const remove = useMutation({
    mutationFn: () => cases.remove([id]),
    onSuccess: async () => {
      setDeleted(true);
      await client.invalidateQueries({ queryKey: CASES_KEY });
      onDeleted();
    },
  });

  const submit = () => {
    const problems = draft.problems();
    draft.setErrors(problems);
    if (Object.keys(problems).length === 0) save.mutate();
  };
  const failed = save.error ?? reload.error ?? remove.error;
  const busy = save.isPending || reload.isPending || remove.isPending;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm font-semibold text-text-main">{`Grupo: ${GROUP_LABEL[base.summary.group]}`}</span>
        <button
          type="button"
          className={setupBtn}
          onClick={() => {
            group.reset();
            setAsking('group');
          }}
        >
          Cambiar grupo
        </button>
        <button type="button" className={setupBtn} disabled={busy} onClick={() => setAsking('delete')}>
          Eliminar
        </button>
      </div>
      {notice ? (
        <p role="status" className="text-sm text-text-main">
          {notice}
        </p>
      ) : null}
      <CaseEditor
        draft={draft}
        fiscal={fiscal.data}
        disabled={busy}
        severe={isSevere}
        onSevere={setSevere}
        document={
          <DocumentView tall src={fileUrl(id)} pdf={base.contentType === 'application/pdf'} name={base.summary.fileName} />
        }
        footer={
          <>
            {failed ? (
              <div role="alert" className="space-y-2 text-sm font-medium text-status-danger">
                <p>{userMessage(failed, 'No se pudo guardar el caso. Intentá de nuevo.')}</p>
                {stale ? (
                  <button type="button" className={setupBtn} disabled={busy} onClick={() => reload.mutate()}>
                    Cargar la versión actual
                  </button>
                ) : null}
              </div>
            ) : null}
            <SaveBar
              dirty={dirty}
              saving={save.isPending}
              onDiscard={() => {
                setSevere(null);
                draft.reset();
                save.reset();
              }}
              onSave={submit}
            />
          </>
        }
      />
      {asking === 'group' ? (
        <GroupModal
          initial={base.summary.group}
          busy={group.isPending}
          error={group.error ? userMessage(group.error, 'No se pudo cambiar el grupo. Intentá de nuevo.') : null}
          onClose={() => setAsking(null)}
          onChange={(next) => group.mutate(next)}
        />
      ) : null}
      <ConfirmDialog
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          remove.mutate();
        }}
        title="¿Eliminar este caso?"
        description="Deja de usarse en las pruebas nuevas. Lo podés recuperar desde Eliminados."
        message={null}
        confirmLabel="Eliminar"
        destructive
      />
      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        description="Hay cambios sin guardar."
        {...UNSAVED}
        destructive
      />
    </>
  );
}

export function LabCase({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  // Never from the cache: the revision has to be the one of now.
  const detail = useQuery({
    queryKey: [...CASES_KEY, 'one', id],
    queryFn: () => cases.get(id),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (detail.data) return <Loaded key={id} initial={detail.data} onDeleted={onDeleted} />;
  return detail.isError ? (
    <LoadFailure
      message={userMessage(detail.error, 'No se pudo cargar el caso.')}
      busy={detail.isFetching}
      onRetry={() => void detail.refetch()}
    />
  ) : (
    <p aria-busy="true" className="text-sm text-text-muted">
      Cargando…
    </p>
  );
}
