'use client';

/**
 * «Traer de un Excel o CSV» (sellium-excel S2-S5): file, columns, review, done. The load lives in
 * the address, so a reload keeps the file and the corrections. Nothing is said to be saved or not
 * saved without the server having answered it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ImportDto } from '@vantegrate/api-types';
import PageHeader from '@/core/components/ui/PageHeader';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { userMessage } from '@/core/lib/errors/userError';
import { IMPORT_GRANT } from '@/core/lib/registry/listProfiles';
import { imports, ImportError, isInProgress, isTryAgain } from './client';
import ColumnsStep from './ColumnsStep';
import DoneStep from './DoneStep';
import FileStep from './FileStep';
import RecentLoads from './RecentLoads';
import ReviewStep, { type ConfirmFigures, type SaveFailure } from './ReviewStep';
import Steps from './Steps';
import { BUTTON, Notice, PRIMARY, Working } from './parts';
import { agree, WORDS, type ImportObject } from './words';

type View =
  | { at: 'file' }
  | { at: 'loading' }
  /** `id`: the load «Reintentar» opens, with what was writing it. */
  | { at: 'load-failed'; message: string; id: string; what?: 'save' | 'undo' }
  | { at: 'load' }
  | { at: 'saving' }
  | { at: 'undoing' }
  /**
   * The load is being written by a request (this page's, or another one): asked until it ends.
   * Without `what`, it is not known whether it is saved or undone.
   */
  | { at: 'waiting'; id: string; what?: 'save' | 'undo'; now?: boolean; expired?: boolean }
  /** An answer was lost: asking what happened. `asked`: the server could not be asked. */
  | { at: 'checking'; step: 'save' | 'undo'; asked: boolean };

export type Step = 'columns' | 'review';

const RETRY_MS = 5_000;
/** How often a load being written is asked about, and for how long before giving up. */
const POLL_MS = 3_000;
const GIVE_UP_MS = 120_000;

/**
 * The address without navigating: a reload finds the load, its step and a save under way. It passes
 * no state of its own, so the router learns the address and a refresh does not put the old one back.
 */
function remember(load: string | null, extra: Record<string, string> = {}) {
  const query = load ? `?${new URLSearchParams({ load, ...extra })}` : '';
  window.history.replaceState(null, '', `${window.location.pathname}${query}`);
}

export default function ImportPage({ object }: { object: ImportObject }) {
  const words = WORDS[object];
  const title = `Traer ${words.many} de un Excel`;
  const router = useRouter();
  const address = useSearchParams();
  // Read once: from then on the address follows the page.
  const [first] = useState(() => ({
    load: address?.get('load') ?? null,
    step: address?.get('step') === 'review' ? ('review' as const) : ('columns' as const),
    saving: address?.get('saving') === '1',
    undoing: address?.get('undoing') === '1',
  }));
  const { permissions, loading, error: permissionsError } = useEffectivePermissions();
  const allowed =
    permissions.has(IMPORT_GRANT) &&
    (permissions.has(`${words.resource}:create`) || permissions.has(`${words.resource}:edit`));

  const [view, setView] = useState<View>(first.load ? { at: 'loading' } : { at: 'file' });
  const [load, setLoad] = useState<ImportDto | null>(null);
  const [step, setStep] = useState<Step>(first.step);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const { showConfirm, dialog } = useConfirm();
  // A second click arrives before React draws the first one.
  const busy = useRef(false);

  const show = useCallback((dto: ImportDto, at: Step) => {
    setLoad(dto);
    setStep(at);
    setView({ at: 'load' });
    remember(dto.id, dto.status === 'draft' ? { step: at } : {});
    // Saved or undone, the lists the browser kept from before are old: «Ver los productos» asks again.
    if (dto.status !== 'draft') router.refresh();
  }, [router]);

  const wait = useCallback((id: string, what?: 'save' | 'undo') => {
    setView({ at: 'waiting', id, what });
    remember(id, what === 'save' ? { step: 'review', saving: '1' } : what === 'undo' ? { undoing: '1' } : {});
  }, []);

  /** Shows how a save or an undo ended, from the load as the server has it now. */
  const settle = useCallback(
    (dto: ImportDto, what?: 'save' | 'undo') => {
      show(dto, 'review');
      // A draft has nothing saved: whatever was writing it saved nothing.
      if (dto.status === 'draft' && what !== 'undo') {
        setFailure({
          text: `No se guardó ${agree(words, 'ningún', 'ninguna')} ${words.one}. Tu archivo y tus correcciones siguen acá: podés probar de nuevo.`,
          retry: true,
        });
      }
      if (what === 'undo' && dto.status === 'saved') {
        setFailure({ text: 'No se deshizo nada. La carga sigue guardada: podés probar de nuevo.' });
      }
    },
    [show, words],
  );

  /** Asks what became of a save or an undo, and says only what the server answered. */
  const check = useCallback(
    async (id: string, what: 'save' | 'undo') => {
      setView({ at: 'checking', step: what, asked: false });
      const outcome = await imports.outcome(id);
      if (outcome === 'unknown') {
        setView({ at: 'checking', step: what, asked: true });
        return;
      }
      if (outcome === 'running') {
        wait(id, what);
        return;
      }
      if (outcome === 'gone') {
        remember(null);
        setView({
          at: 'load-failed',
          id,
          message: `Esa carga ya no está y no podemos saber cómo terminó. Mirá la lista de ${words.many} antes de volver a subir el archivo.`,
        });
        return;
      }
      try {
        settle(await imports.get(id), what);
      } catch (error) {
        if (isInProgress(error)) wait(id, what);
        else setView({ at: 'checking', step: what, asked: true });
      }
    },
    [settle, wait, words],
  );

  const open = useCallback(
    async (id: string, at: Step, what?: 'save' | 'undo') => {
      try {
        const dto = await imports.get(id);
        if (what === 'save' && dto.status === 'draft') {
          setLoad(dto);
          void check(dto.id, what);
        } else if (what === 'undo' && dto.status === 'saved') {
          setLoad(dto);
          void check(dto.id, what);
        } else {
          show(dto, at);
        }
      } catch (error) {
        if (isInProgress(error)) {
          wait(id, what);
          return;
        }
        setView({ at: 'load-failed', id, what, message: userMessage(error, 'No pudimos abrir la carga. Probá de nuevo.') });
      }
    },
    [show, check, wait],
  );

  const opened = useRef(false);
  useEffect(() => {
    if (!allowed || opened.current) return;
    opened.current = true;
    // Every state it sets comes after the server answered.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (first.load) void open(first.load, first.step, first.saving ? 'save' : first.undoing ? 'undo' : undefined);
  }, [allowed, first, open]);

  // Asked while it is being written; leaving the page stops it.
  useEffect(() => {
    if (view.at !== 'waiting' || view.expired) return;
    const { id, what } = view;
    const until = Date.now() + GIVE_UP_MS;
    let left = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const dto = await imports.get(id);
        if (!left) settle(dto, what);
        return;
      } catch (error) {
        if (left) return;
        // Still running, busy or unreachable: ask again. Any other refusal is final.
        const final = error instanceof ImportError && !error.lost && !isInProgress(error) && !isTryAgain(error);
        if (final) {
          setView({ at: 'load-failed', id, what, message: userMessage(error, 'No pudimos abrir la carga. Probá de nuevo.') });
          return;
        }
      }
      if (Date.now() >= until) setView({ at: 'waiting', id, what, expired: true });
      else timer = setTimeout(ask, POLL_MS);
    };
    timer = setTimeout(ask, view.now ? 0 : POLL_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [view, settle]);

  // Nobody answered yet: asked again on its own, too.
  const waiting = view.at === 'checking' && view.asked ? view.step : null;
  useEffect(() => {
    if (!waiting || !load) return;
    const timer = setTimeout(() => void check(load.id, waiting), RETRY_MS);
    return () => clearTimeout(timer);
  }, [waiting, load, check]);

  const writing = view.at === 'saving' || view.at === 'undoing';
  useEffect(() => {
    if (!writing) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [writing]);

  const restart = () => {
    remember(null);
    setLoad(null);
    setFailure(null);
    setView({ at: 'file' });
  };

  const openEarlier = (id: string) => {
    setFailure(null);
    setView({ at: 'loading' });
    void open(id, 'review');
  };

  const save = async (figures: ConfirmFigures) => {
    if (!load || busy.current) return;
    busy.current = true;
    setFailure(null);
    setView({ at: 'saving' });
    remember(load.id, { step: 'review', saving: '1' });
    try {
      show(await imports.confirm(load.id, figures), 'review');
    } catch (error) {
      if (isInProgress(error)) {
        wait(load.id, 'save');
      } else if (error instanceof ImportError && (error.lost || error.code === 'IMPORT_UNCONFIRMED')) {
        await check(load.id, 'save');
      } else {
        setFailure({
          text: userMessage(error, 'No se pudo guardar. No se guardó nada. Probá de nuevo.'),
          retry: isTryAgain(error),
          row: error instanceof ImportError ? error.row : null,
        });
        setView({ at: 'load' });
        remember(load.id, { step: 'review' });
      }
    } finally {
      busy.current = false;
    }
  };

  const undo = async () => {
    if (!load || busy.current) return;
    const yes = await showConfirm({
      title: 'Deshacer la carga',
      description: `Lo que creó esta carga va a la papelera y lo que actualizó vuelve a como estaba.`,
      message: `Lo que alguien haya cambiado después se deja como está y te decimos cuál es.`,
      confirmLabel: 'Deshacer',
      destructive: true,
    });
    if (yes) await takeBack();
  };

  const takeBack = async () => {
    if (!load || busy.current) return;
    busy.current = true;
    setFailure(null);
    setView({ at: 'undoing' });
    remember(load.id, { undoing: '1' });
    try {
      show(await imports.undo(load.id), 'review');
    } catch (error) {
      if (isInProgress(error)) {
        wait(load.id, 'undo');
      } else if (error instanceof ImportError && (error.lost || error.code === 'IMPORT_UNCONFIRMED')) {
        await check(load.id, 'undo');
      } else {
        setFailure({ text: userMessage(error, 'No se pudo deshacer. No se deshizo nada.'), retry: isTryAgain(error) });
        setView({ at: 'load' });
        remember(load.id);
      }
    } finally {
      busy.current = false;
    }
  };

  const listHref = `/sellium/${words.slug}`;
  const current = view.at === 'file' || !load ? 0 : load.status !== 'draft' ? 3 : step === 'columns' ? 1 : 2;

  if (loading) return <p className="text-sm text-text-muted">Cargando…</p>;
  if (!allowed) {
    return (
      <div className="space-y-4">
        <PageHeader title={title} />
        <Notice
          title={permissionsError ?? `No tenés permiso para traer ${words.many} desde un archivo.`}
          detail={permissionsError ? undefined : 'Pedíselo a quien administra los permisos.'}
        >
          <Link href={listHref} className={BUTTON}>
            Volver a la lista
          </Link>
        </Notice>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title={title}
        actionsBeside="always"
        actions={
          writing ? undefined : (
            <Link href={listHref} className={BUTTON}>
              {view.at === 'waiting' || (load && load.status !== 'draft') ? 'Volver a la lista' : 'Cancelar'}
            </Link>
          )
        }
      />
      {/* Opened on a load being written, the step is not known. */}
      {view.at === 'waiting' && !load ? null : <Steps current={current} />}

      {view.at === 'file' ? (
        <>
          <FileStep object={object} onLoaded={(dto) => show(dto, 'columns')} />
          <RecentLoads object={object} onOpen={openEarlier} />
        </>
      ) : null}
      {view.at === 'loading' ? <Working title="Abriendo la carga…" /> : null}
      {view.at === 'load-failed' ? (
        <Notice title={view.message}>
          <button type="button" className={BUTTON} onClick={() => {
              setView({ at: 'loading' });
              void open(view.id, step, view.what);
            }}>
            Reintentar
          </button>
          <button type="button" className={PRIMARY} onClick={restart}>
            Elegir otro archivo
          </button>
        </Notice>
      ) : null}
      {view.at === 'saving' ? (
        <Working
          title="Estamos guardando…"
          detail="Puede tardar un par de minutos. No cierres esta página ni vuelvas atrás: esperá a que termine."
        />
      ) : null}
      {view.at === 'undoing' ? (
        <Working title="Estamos deshaciendo la carga…" detail="Puede tardar un par de minutos. No cierres esta página." />
      ) : null}
      {view.at === 'waiting' && !view.expired ? (
        <Working
          title={
            view.what === 'save'
              ? 'Se está guardando…'
              : view.what === 'undo'
                ? 'Se está deshaciendo…'
                : 'Esta carga todavía se está guardando o deshaciendo…'
          }
          detail="Preguntamos cada pocos segundos cómo terminó. Podés salir y volver a abrir esta página."
        />
      ) : null}
      {view.at === 'waiting' && view.expired ? (
        <Notice title="Todavía no terminó" detail="Llevamos un par de minutos preguntando. Volvé a mirar en un rato; no vuelvas a subir el archivo.">
          <button type="button" className={PRIMARY} onClick={() => setView({ at: 'waiting', id: view.id, what: view.what, now: true })}>
            Volver a mirar
          </button>
        </Notice>
      ) : null}
      {view.at === 'checking' && !view.asked ? (
        <Working
          title="Se cortó la conexión. Estamos preguntando cómo terminó…"
          detail="Puede tardar un par de minutos. No cierres esta página."
        />
      ) : null}
      {view.at === 'checking' && view.asked && load ? (
        <Notice
          title={view.step === 'save' ? 'No sabemos todavía si se guardó' : 'No sabemos todavía si se deshizo'}
          detail="No pudimos hablar con el servidor. Revisá tu conexión: preguntamos de nuevo cada unos segundos. No vuelvas a subir el archivo."
        >
          <button type="button" className={PRIMARY} onClick={() => void check(load.id, view.step)}>
            Volver a preguntar
          </button>
        </Notice>
      ) : null}

      {view.at === 'load' && load ? (
        load.status !== 'draft' ? (
          <DoneStep load={load} object={object} onInProgress={() => wait(load.id)} failure={failure?.text} onRetry={failure?.retry ? () => void takeBack() : undefined} onUndo={() => void undo()} onRestart={restart} />
        ) : step === 'columns' ? (
          <ColumnsStep
            load={load}
            onInProgress={() => wait(load.id)}
            object={object}
            onChange={setLoad}
            onBack={restart}
            onReview={() => show(load, 'review')}
          />
        ) : (
          <ReviewStep
            load={load}
            onInProgress={() => wait(load.id)}
            object={object}
            failure={failure}
            onClearFailure={() => setFailure(null)}
            onBack={() => {
              setFailure(null);
              show(load, 'columns');
            }}
            onConfirm={(figures) => void save(figures)}
          />
        )
      ) : null}
      {dialog}
    </div>
  );
}
