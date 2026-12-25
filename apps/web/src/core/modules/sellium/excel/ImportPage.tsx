'use client';

/**
 * «Traer de un Excel o CSV» (sellium-excel S2-S5): file, columns, review, done. The load lives in
 * the address, so a reload keeps the file and the corrections. Nothing is said to be saved or not
 * saved without the server having answered it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { ImportDto } from '@vantegrate/api-types';
import PageHeader from '@/core/components/ui/PageHeader';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { userMessage } from '@/core/lib/errors/userError';
import { IMPORT_GRANT } from '@/core/lib/registry/listProfiles';
import { imports, ImportError } from './client';
import ColumnsStep from './ColumnsStep';
import DoneStep from './DoneStep';
import FileStep from './FileStep';
import ReviewStep, { type ConfirmFigures, type SaveFailure } from './ReviewStep';
import { BUTTON, Notice, PRIMARY, Working } from './parts';
import { WORDS, type ImportObject } from './words';

type View =
  | { at: 'file' }
  | { at: 'loading' }
  | { at: 'load-failed'; message: string }
  | { at: 'load' }
  | { at: 'saving' }
  | { at: 'undoing' }
  /** An answer was lost: asking what happened. `asked`: the server could not be asked. */
  | { at: 'checking'; step: 'save' | 'undo'; asked: boolean };

export type Step = 'columns' | 'review';

const RETRY_MS = 5_000;

/** The address without navigating: a reload finds the load, its step and a save under way. */
function remember(load: string | null, extra: Record<string, string> = {}) {
  const query = load ? `?${new URLSearchParams({ load, ...extra })}` : '';
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${query}`);
}

const STEPS = ['Archivo', 'Columnas', 'Revisar', 'Listo'];

export default function ImportPage({ object }: { object: ImportObject }) {
  const words = WORDS[object];
  const title = `Traer ${words.many} de un Excel`;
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
  }, []);

  /** Asks what became of a save or an undo, and says only what the server answered. */
  const check = useCallback(
    async (id: string, what: 'save' | 'undo') => {
      setView({ at: 'checking', step: what, asked: false });
      const outcome = await imports.outcome(id);
      if (outcome === 'unknown') {
        setView({ at: 'checking', step: what, asked: true });
        return;
      }
      if (outcome === 'gone') {
        remember(null);
        setView({
          at: 'load-failed',
          message: `Esa carga ya no está y no podemos saber cómo terminó. Mirá la lista de ${words.many} antes de volver a subir el archivo.`,
        });
        return;
      }
      try {
        const dto = await imports.get(id);
        show(dto, 'review');
        if (what === 'save' && outcome === 'draft') {
          setFailure({
            text: `No se guardó ningún ${words.one}. Tu archivo y tus correcciones siguen acá: podés probar de nuevo.`,
            retry: true,
          });
        }
        if (what === 'undo' && outcome === 'saved') {
          setFailure({ text: 'No se deshizo nada. La carga sigue guardada: podés probar de nuevo.' });
        }
      } catch {
        setView({ at: 'checking', step: what, asked: true });
      }
    },
    [show, words],
  );

  const open = useCallback(async () => {
    if (!first.load) return;
    setView({ at: 'loading' });
    try {
      const dto = await imports.get(first.load);
      if (first.saving && dto.status === 'draft') {
        setLoad(dto);
        void check(dto.id, 'save');
      } else if (first.undoing && dto.status === 'saved') {
        setLoad(dto);
        void check(dto.id, 'undo');
      } else {
        show(dto, first.step);
      }
    } catch (error) {
      setView({ at: 'load-failed', message: userMessage(error, 'No pudimos abrir la carga. Probá de nuevo.') });
    }
  }, [first, show, check]);

  const opened = useRef(false);
  useEffect(() => {
    if (!allowed || opened.current) return;
    opened.current = true;
    void open();
  }, [allowed, open]);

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

  const save = async (figures: ConfirmFigures) => {
    if (!load || busy.current) return;
    busy.current = true;
    setFailure(null);
    setView({ at: 'saving' });
    remember(load.id, { step: 'review', saving: '1' });
    try {
      show(await imports.confirm(load.id, figures), 'review');
    } catch (error) {
      if (error instanceof ImportError && (error.lost || error.code === 'IMPORT_UNCONFIRMED')) {
        await check(load.id, 'save');
      } else {
        setFailure({
          text: userMessage(error, 'No se pudo guardar. No se guardó nada. Probá de nuevo.'),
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
    if (!yes || busy.current) return;
    busy.current = true;
    setFailure(null);
    setView({ at: 'undoing' });
    remember(load.id, { undoing: '1' });
    try {
      show(await imports.undo(load.id), 'review');
    } catch (error) {
      if (error instanceof ImportError && (error.lost || error.code === 'IMPORT_UNCONFIRMED')) {
        await check(load.id, 'undo');
      } else {
        setFailure({ text: userMessage(error, 'No se pudo deshacer. No se deshizo nada.') });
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
        actions={
          writing ? undefined : (
            <Link href={listHref} className={BUTTON}>
              {load && load.status !== 'draft' ? 'Volver a la lista' : 'Cancelar'}
            </Link>
          )
        }
      />
      <ol aria-label="Pasos" className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold">
        {STEPS.map((name, i) => (
          <li
            key={name}
            aria-current={i === current ? 'step' : undefined}
            className={i === current ? 'text-primary' : 'text-text-muted'}
          >
            {`${i + 1} ${name}`}
          </li>
        ))}
      </ol>

      {view.at === 'file' ? <FileStep object={object} onLoaded={(dto) => show(dto, 'columns')} /> : null}
      {view.at === 'loading' ? <Working title="Abriendo la carga…" /> : null}
      {view.at === 'load-failed' ? (
        <Notice title={view.message}>
          <button type="button" className={BUTTON} onClick={() => void open()}>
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
          <DoneStep load={load} object={object} failure={failure?.text} onUndo={() => void undo()} onRestart={restart} />
        ) : step === 'columns' ? (
          <ColumnsStep
            load={load}
            object={object}
            onChange={setLoad}
            onBack={restart}
            onReview={() => show(load, 'review')}
          />
        ) : (
          <ReviewStep
            load={load}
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
