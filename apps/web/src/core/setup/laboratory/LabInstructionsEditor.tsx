'use client';

import React, { useDeferredValue, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCurrentInstructionsDto, LabInstructionsDto, LabReadingDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import type { SetupCrumb } from '@/core/setup/components/SetupBreadcrumbs';
import {
  SetupColumns,
  SetupField,
  SetupPageHeader,
  SetupSection,
  setupBtn,
  setupBtnPrimary,
  setupInput,
  useUnsavedChangesGuard,
} from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { INSTRUCTIONS_KEY, instructions, readDocument, readFailure, type ReadFailure } from './api';
import { FilePicker } from './document';
import { UNSAVED } from './LabNewCase';
import { ReadingResults } from './readings';
import { RulesChanges } from './RulesChanges';
import { SETTINGS_HREF } from './section';
import { useModelName } from './useModelName';

/** As the server counts them: by character. */
const MAX_NAME = 80;
const MAX_RULES = 20_000;

function tooLong(text: string, max: number): string | undefined {
  const over = [...text].length - max;
  if (over <= 0) return undefined;
  return `Te pasaste por ${over} ${over === 1 ? 'carácter' : 'caracteres'}.`;
}

/** One file read with today's rules and with the ones on screen, which are not saved by it. */
function TryRules({ rules, used, asked }: { rules: string; used: string; asked: number }) {
  const nameOf = useModelName();
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [done, setDone] = useState<{ rules: string; results: LabReadingDto[] } | null>(null);
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'start' });
    box.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [asked]);

  const run = async () => {
    if (!file || reading) return;
    setDone(null);
    setFailure(null);
    setReading(true);
    try {
      setDone({ rules, results: await readDocument(file, { rules, compare: true }) });
    } catch (err) {
      const refused = err instanceof AdminApiError ? err.fieldErrors['/rules'] : undefined;
      setFailure(refused ? { text: refused, settings: false } : readFailure(err));
    } finally {
      setReading(false);
    }
  };
  const short = (r: LabReadingDto) => (r.inUse ? 'Las de hoy' : 'Esta versión');

  return (
    <div ref={box} className="scroll-mt-4 space-y-5">
      <SetupSection id="probar-una" title={`Probar con una factura · ${nameOf(used)}`}>
        <FilePicker
          file={file}
          disabled={reading}
          onChange={(next) => {
            setFile(next);
            setDone(null);
            setFailure(null);
          }}
        />
        <button
          type="button"
          className={`${setupBtnPrimary} max-sm:w-full`}
          disabled={!file || reading}
          aria-busy={reading}
          onClick={() => void run()}
        >
          {reading ? 'Leyendo…' : 'Leer'}
        </button>
        {failure ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {failure.text}{' '}
            {failure.settings ? (
              <Link href={SETTINGS_HREF} className="font-semibold text-primary underline underline-offset-4">
                Ir a Ajustes
              </Link>
            ) : null}
          </p>
        ) : null}
        <p role="status" className="text-sm text-text-muted">
          {reading ? 'Puede tardar hasta dos minutos.' : done ? 'Listo: el resultado está abajo.' : null}
        </p>
        {done && done.rules !== rules ? (
          <p className="text-sm font-medium text-status-warning">El texto cambió después de esta lectura.</p>
        ) : null}
      </SetupSection>
      {done ? (
        <ReadingResults
          results={done.results}
          names={{ heading: short, short, same: 'Las dos leyeron lo mismo', table: 'Lo que leyó cada una' }}
        />
      ) : null}
    </div>
  );
}

type Draft = { name: string; rules: string };

/** Rules that are only read: what is in force, or the originals. */
type ReadOnly = { title: string; rules: string; inForce: boolean };

/** `null` for the address of a version or of a new one. */
function readOnlyOf(id: string, current: LabCurrentInstructionsDto): ReadOnly | null {
  if (id !== 'hoy' && id !== 'originales') return null;
  // A server that knows nothing of publishing says only `rules`.
  if (typeof current.originals !== 'boolean') return { title: 'Las de hoy', rules: current.rules, inForce: true };
  if (id === 'originales' && !current.originals) {
    return { title: 'Las originales', rules: current.originalRules, inForce: false };
  }
  return { title: current.originals ? 'Las originales' : current.name!, rules: current.rules, inForce: true };
}

function Editor({
  version,
  shown,
  inForce,
  current,
  used,
  canRun,
  crumbs,
  notice,
  onNotice,
  onSaved,
  onTest,
}: {
  /** `null` for a new one, and for what is only read. */
  version: LabInstructionsDto | null;
  shown: ReadOnly | null;
  /** The id of the version Arconte reads with. */
  inForce: string | undefined;
  /** The rules in force, «las de hoy». */
  current: string;
  used: string;
  canRun: boolean;
  crumbs: SetupCrumb[];
  notice: string | null;
  onNotice: (next: string | null) => void;
  onSaved: (id: string) => void;
  onTest: (id: string) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const startOf = (from: LabInstructionsDto | null): Draft => ({
    name: from?.name ?? '',
    rules: from?.rules ?? shown?.rules ?? current,
  });
  // What the person is editing over: replaced only when they save or ask for the current one.
  const [base, setBase] = useState(version);
  const [draft, setDraft] = useState(() => startOf(version));
  const [replacing, setReplacing] = useState(false);
  const [trying, setTrying] = useState(0);
  const { name } = draft;
  // What is only read follows what is in force.
  const rules = shown?.rules ?? draft.rules;
  const start = startOf(base);
  const dirty = !shown && (name !== start.name || rules !== start.rules);
  const readOnly = !!shown || !!base?.deletedAt;
  const isUsed = shown ? shown.inForce : !!base && (base.inUse || base.id === inForce);
  const badge = base?.deletedAt ? 'Eliminada' : isUsed ? 'En uso' : null;
  const guard = useUnsavedChangesGuard(dirty);
  // Comparing a long text must not hold the typing back.
  const compared = useDeferredValue(rules);

  const show = (next: LabInstructionsDto) => {
    setBase(next);
    setDraft(startOf(next));
  };
  const save = useMutation({
    mutationFn: () =>
      base
        ? instructions.update(base.id, { name, rules, revision: base.revision })
        : instructions.create({ name, rules }),
    onMutate: () => onNotice(null),
    onSuccess: async (next) => {
      show(next);
      await client.invalidateQueries({ queryKey: INSTRUCTIONS_KEY });
    },
  });
  // Given to `mutate`, these do not run for who already left the page.
  const submit = () =>
    save.mutate(undefined, {
      onSuccess: (next) => {
        onNotice('Guardado.');
        if (!base) onSaved(next.id);
      },
    });
  const reload = useMutation({
    mutationFn: () => instructions.get(base!.id),
    onSuccess: (next) => {
      save.reset();
      show(next);
    },
  });
  const restore = useMutation({
    mutationFn: () => instructions.restore(base!.id),
    onSuccess: async (next) => {
      show(next);
      await client.invalidateQueries({ queryKey: INSTRUCTIONS_KEY });
    },
  });

  const refused = save.error instanceof AdminApiError ? save.error : null;
  const nameError =
    refused?.fieldErrors['/name'] ?? (refused?.code === 'LAB_INSTRUCTIONS_NAME_TAKEN' ? refused.message : undefined);
  const rulesError = refused?.fieldErrors['/rules'];
  const failed = reload.error ?? restore.error ?? (nameError || rulesError ? null : save.error);
  const busy = save.isPending || reload.isPending || restore.isPending;
  const change = (next: Partial<Draft>) => {
    setDraft((now) => ({ ...now, ...next }));
    save.reset();
  };
  const backToToday = () => {
    // Only what was never saved would be lost.
    if (rules !== start.rules && rules !== current) setReplacing(true);
    else change({ rules: current });
  };

  return (
    <>
      <SetupPageHeader
        crumbs={crumbs}
        title={shown ? shown.title : base ? base.name : 'Nueva versión'}
        badge={
          badge ? (
            <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
              {badge}
            </span>
          ) : undefined
        }
        actions={
          shown ? undefined : base?.deletedAt ? (
            <button type="button" className={setupBtn} disabled={busy} onClick={() => restore.mutate(undefined, { onSuccess: () => onNotice('Versión recuperada.') })}>
              Recuperar
            </button>
          ) : (
            <>
              {canRun ? (
                <button type="button" className={setupBtn} onClick={() => setTrying((n) => n + 1)}>
                  Probar con una factura
                </button>
              ) : null}
              {canRun && base ? (
                <button
                  type="button"
                  className={setupBtn}
                  disabled={dirty || busy}
                  aria-describedby={dirty ? `${id}-unsaved` : undefined}
                  onClick={() => onTest(base.id)}
                >
                  Probar con mis facturas
                </button>
              ) : null}
              <button
                type="button"
                className={setupBtnPrimary}
                disabled={busy || (!!base && !dirty)}
                aria-busy={save.isPending}
                onClick={submit}
              >
                {save.isPending ? 'Guardando…' : 'Guardar'}
              </button>
            </>
          )
        }
      />
      {canRun && base && dirty ? (
        <p id={`${id}-unsaved`} className="text-sm text-text-muted">
          Guardá para probarla con tus facturas.
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-text-main">
          {notice}
        </p>
      ) : null}
      {failed ? (
        <div role="alert" className="space-y-2 text-sm font-medium text-status-danger">
          <p>{userMessage(failed, 'No se pudo guardar la versión. Intentá de nuevo.')}</p>
          {refused?.code === 'LAB_INSTRUCTIONS_CHANGED' ? (
            <button type="button" className={setupBtn} disabled={busy} onClick={() => reload.mutate()}>
              Cargar la versión actual
            </button>
          ) : null}
        </div>
      ) : null}
      <SetupColumns
        aside={
          shown ? null : (
            <SetupSection id="que-cambia" title="Qué cambia">
              <RulesChanges current={current} tried={compared} />
            </SetupSection>
          )
        }
      >
        <SetupSection
          id="instrucciones"
          title="Instrucciones"
          actions={
            readOnly ? undefined : (
              <button type="button" className={setupBtn} disabled={busy || rules === current} onClick={backToToday}>
                Volver a las de hoy
              </button>
            )
          }
        >
          {shown ? null : (
            <SetupField id={`${id}-name`} label="Nombre" error={nameError} warning={tooLong(name, MAX_NAME)}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  autoComplete="off"
                  className={`${setupInput} max-sm:text-base`}
                  value={name}
                  readOnly={readOnly}
                  disabled={busy}
                  onChange={(e) => change({ name: e.target.value })}
                />
              )}
            </SetupField>
          )}
          <SetupField id={`${id}-rules`} label="Reglas" error={rulesError} warning={tooLong(rules, MAX_RULES)}>
            {(aria) => (
              <textarea
                {...aria}
                rows={18}
                className={`${setupInput} py-2 leading-6 max-sm:text-base`}
                value={rules}
                readOnly={readOnly}
                disabled={busy}
                onChange={(e) => change({ rules: e.target.value })}
              />
            )}
          </SetupField>
        </SetupSection>
      </SetupColumns>
      {trying > 0 && canRun ? <TryRules rules={rules} used={used} asked={trying} /> : null}
      <ConfirmDialog
        open={replacing}
        onClose={() => setReplacing(false)}
        onCancel={() => setReplacing(false)}
        onConfirm={() => {
          setReplacing(false);
          change({ rules: current });
        }}
        title="¿Volver a las de hoy?"
        description="Se pierde lo que escribiste en las reglas y no guardaste."
        message={null}
        confirmLabel="Reemplazar"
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

/** `id` is a version, `nueva`, `hoy` for the rules in use, or `originales`. */
export function LabInstructionsEditor({
  id,
  ...props
}: Omit<React.ComponentProps<typeof Editor>, 'version' | 'shown' | 'inForce' | 'current'> & { id: string }) {
  const saved = id !== 'hoy' && id !== 'originales' && id !== 'nueva';
  const list = useQuery({
    queryKey: [...INSTRUCTIONS_KEY, false],
    queryFn: () => instructions.list(false),
    retry: false,
  });
  // Never from the cache: the revision has to be the one of now.
  const one = useQuery({
    queryKey: [...INSTRUCTIONS_KEY, 'one', id],
    queryFn: () => instructions.get(id),
    enabled: saved,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (list.data && (!saved || one.data)) {
    return (
      <Editor
        {...props}
        version={saved ? one.data! : null}
        shown={readOnlyOf(id, list.data.current)}
        inForce={list.data.current.instructionsId}
        current={list.data.current.rules}
      />
    );
  }
  const error = list.error ?? one.error;
  return (
    <>
      <SetupPageHeader crumbs={props.crumbs} title="Instrucciones" />
      {error ? (
        <LoadFailure
          message={userMessage(error, 'No se pudo cargar la versión.')}
          busy={list.isFetching || one.isFetching}
          onRetry={() => {
            void list.refetch();
            if (saved) void one.refetch();
          }}
        />
      ) : (
        <p aria-busy="true" className="text-sm text-text-muted">
          Cargando…
        </p>
      )}
    </>
  );
}
