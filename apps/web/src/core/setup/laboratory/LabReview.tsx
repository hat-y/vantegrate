'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabReviewDetailDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { setupBtn, setupBtnPrimary, useUnsavedChangesGuard } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CASES_KEY, FISCAL_KEY, FISCAL_QUERY, POLL_MS, REVIEW_KEY, reviewFileUrl, reviews } from './api';
import { CaseEditor } from './CaseEditor';
import { useCaseDraft, type Values } from './caseDraft';
import { DocumentView } from './document';
import { GROUP_LABEL, othersMoved } from './GroupModal';
import { UNSAVED } from './LabNewCase';
import { isReading, NO_READING } from './PendingReviews';
import { SETTINGS_HREF } from './section';

const NONE_LEFT = 'No quedan más por revisar.';
const isDone = (err: unknown) => err instanceof AdminApiError && err.code === 'LAB_REVIEW_DONE';

/** Where to go next, and what to say there; `null` goes back to the list. */
type Leave = (next: string | null, notice: string) => void;

/** Somebody else confirmed it: say it and take the next one that is ready. */
async function passOn(id: string, onLeave: Leave) {
  const list = await reviews.list(false).catch(() => null);
  const next = list?.reviews.find((r) => r.id !== id && !isReading(r))?.id ?? null;
  const none = list && !next && list.reviews.every((r) => r.id === id);
  onLeave(next, `Otra persona ya lo había revisado.${none ? ` ${NONE_LEFT}` : ''}`);
}

function Loaded({
  detail,
  canRun,
  onLeave,
}: {
  detail: LabReviewDetailDto;
  canRun: boolean;
  onLeave: Leave;
}) {
  const client = useQueryClient();
  const { summary } = detail;
  const id = summary.id;
  const reading = isReading(summary);
  // While it is being read there are no answers to compare yet.
  const fiscal = useQuery({
    queryKey: [...FISCAL_KEY, 'review', id],
    queryFn: () => reviews.fiscalCode(id),
    enabled: !reading,
    ...FISCAL_QUERY,
  });
  const [severe, setSevere] = useState(false);
  const [asking, setAsking] = useState<'read' | 'delete' | null>(null);
  const [gone, setGone] = useState(false);
  const pick = (member: 'value' | 'read'): Values =>
    Object.fromEntries(detail.fields.map((f) => [f.field, f[member] ?? null]));
  const draft = useCaseDraft({
    values: pick('value'),
    lines: detail.lines,
    read: detail.readModel ? pick('read') : null,
    readLines: detail.readModel ? detail.lines : null,
  });
  const dirty = draft.dirty || severe;
  const guard = useUnsavedChangesGuard(dirty && !gone);
  const refresh = () => client.invalidateQueries({ queryKey: CASES_KEY });
  const failed = (err: unknown) => {
    if (isDone(err)) {
      setGone(true);
      return passOn(id, onLeave);
    }
    if (!(err instanceof AdminApiError)) return;
    draft.setErrors(err.fieldErrors);
    if (err.code === 'LAB_REVIEW_READ' || err.code === 'LAB_REVIEW_READING') {
      return client.invalidateQueries({ queryKey: [...REVIEW_KEY, id] });
    }
  };

  const confirm = useMutation({
    mutationFn: () =>
      reviews.confirm(id, { severe, fields: draft.allFields(), lines: draft.changedLines() ?? detail.lines }),
    onSuccess: (done) => {
      setGone(true);
      const next = done.nextId ?? null;
      const left = next
        ? ''
        : done.reading > 0
          ? ` No hay otro listo: ${done.reading === 1 ? 'queda 1' : `quedan ${done.reading}`} leyéndose.`
          : ` ${NONE_LEFT}`;
      onLeave(next, `Caso guardado en «${GROUP_LABEL[done.case.summary.group]}».${othersMoved(done.case.alsoMoved)}${left}`);
      void refresh();
    },
    onError: failed,
  });
  const readAgain = useMutation({
    mutationFn: () => reviews.readAgain(id),
    onSuccess: (next) => {
      client.setQueryData([...REVIEW_KEY, id], next);
      void refresh();
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () => reviews.remove([id]),
    onSuccess: ({ changed }) => {
      // Nothing changed: somebody got there first, and asking again says what happened.
      if (changed === 0) return client.invalidateQueries({ queryKey: [...REVIEW_KEY, id] });
      setGone(true);
      onLeave(null, 'Caso eliminado.');
      void refresh();
    },
    onError: failed,
  });
  const busy = confirm.isPending || readAgain.isPending || remove.isPending;
  const failure = confirm.error ?? readAgain.error ?? remove.error;
  const save = () => {
    const problems = draft.problems();
    draft.setErrors(problems);
    if (Object.keys(problems).length === 0) confirm.mutate();
  };
  const why = summary.noReading;

  return (
    <>
      <p className="text-sm font-semibold text-text-main [overflow-wrap:anywhere]">{summary.fileName}</p>
      {reading ? (
        <p role="status" className="text-sm text-text-main">
          Se está leyendo. Los datos van a aparecer acá.
        </p>
      ) : why ? (
        <div className="space-y-2 text-sm text-text-main">
          <p className="font-medium text-status-warning">{NO_READING[why]}</p>
          <p>
            Podés completar los datos a mano.{' '}
            {why === 'cap-reached' || why === 'key-unavailable' ? (
              <Link href={SETTINGS_HREF} className="font-semibold text-primary underline underline-offset-4">
                Ir a Ajustes
              </Link>
            ) : null}
          </p>
          {canRun ? (
            <button
              type="button"
              className={setupBtn}
              disabled={busy}
              onClick={() => (dirty ? setAsking('read') : readAgain.mutate())}
            >
              Leer de nuevo
            </button>
          ) : null}
        </div>
      ) : null}
      <CaseEditor
        draft={draft}
        fiscal={reading ? undefined : fiscal.data}
        disabled={busy || reading}
        severe={severe}
        onSevere={setSevere}
        document={
          <DocumentView tall src={reviewFileUrl(id)} pdf={detail.contentType === 'application/pdf'} name={summary.fileName} />
        }
        footer={
          <div className="space-y-2">
            {failure && !isDone(failure) ? (
              <p role="alert" className="text-sm font-medium text-status-danger">
                {userMessage(failure, 'No se pudo hacer el cambio. Intentá de nuevo.')}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2 max-sm:[&>*]:flex-1">
              <button type="button" className={setupBtnPrimary} disabled={busy || reading} onClick={save}>
                Guardar y seguir
              </button>
              <button type="button" className={setupBtn} disabled={busy} onClick={() => setAsking('delete')}>
                Eliminar
              </button>
            </div>
          </div>
        }
      />
      <ConfirmDialog
        open={asking === 'read'}
        onClose={() => setAsking(null)}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          readAgain.mutate();
        }}
        title="¿Leer de nuevo?"
        description="Lo que escribiste se pierde."
        message={null}
        confirmLabel="Leer de nuevo"
      />
      <ConfirmDialog
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          remove.mutate();
        }}
        title="¿Eliminar este caso?"
        description="Lo podés recuperar desde Eliminados."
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

export function LabReview({ id, canRun, onLeave }: { id: string; canRun: boolean; onLeave: Leave }) {
  const detail = useQuery({
    queryKey: [...REVIEW_KEY, id],
    queryFn: () => reviews.get(id),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => (query.state.data && isReading(query.state.data.summary) ? POLL_MS : false),
  });
  const done = isDone(detail.error);
  const leave = useRef(onLeave);
  React.useLayoutEffect(() => {
    leave.current = onLeave;
  });
  useEffect(() => {
    if (done) void passOn(id, (...args) => leave.current(...args));
  }, [done, id]);
  if (detail.data && !done) {
    const { summary, readModel } = detail.data;
    // A reading that arrives starts the form again.
    const key = `${id}:${summary.state}:${readModel ?? ''}:${summary.noReading ?? ''}`;
    return <Loaded key={key} detail={detail.data} canRun={canRun} onLeave={onLeave} />;
  }
  return detail.isError && !done ? (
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
