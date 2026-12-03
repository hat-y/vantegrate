'use client';

/**
 * Chat Console → agent personality gear.
 *
 * Inbox header for operators with `chat:configure_agent` (admin by default;
 * others via Setup → Acciones). Opens a Sellium modal: name, tone, how it
 * speaks. Role / versions stay in Setup.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import AgentPersonalityFields from '@/custom/components/chat/AgentPersonalityFields';
import {
  createDefaultAssistantConfig,
  hasEmptyRequiredAssistantFields,
  isAssistantConfigEqual,
  toClientPersonalityApply,
  withPersonalityDials,
} from '@/custom/components/assistant/assistantRuntimeHelpers';
import {
  applyAssistantPersonalityAction,
  getPublishedAssistantPersonalityAction,
} from '@/custom/lib/assistantPersonalityActions';
import type { AssistantConfig } from '@/custom/types/assistantRuntime';

const CONFIGURE_AGENT_GRANT = 'chat:configure_agent';

type LoadState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'ready'; baseline: AssistantConfig }
  | { kind: 'error'; message: string };

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string };

export default function AgentPersonalityControl() {
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const canConfigure =
    !permsLoading && permissions.has(CONFIGURE_AGENT_GRANT);

  const [open, setOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [load, setLoad] = useState<LoadState>({ kind: 'idle' });
  const [draft, setDraft] = useState<AssistantConfig>(
    createDefaultAssistantConfig,
  );
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const closeBtn = useRef<HTMLButtonElement>(null);
  const loadGen = useRef(0);

  const baseline = load.kind === 'ready' ? load.baseline : null;
  const dirty = baseline ? !isAssistantConfigEqual(draft, baseline) : false;
  const savable =
    dirty &&
    !hasEmptyRequiredAssistantFields(draft) &&
    save.kind !== 'saving';

  useEffect(() => {
    if (!open) return;
    const previouslyFocused =
      typeof document !== 'undefined'
        ? (document.activeElement as HTMLElement | null)
        : null;
    closeBtn.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const gen = ++loadGen.current;
    setLoad({ kind: 'loading' });
    setSave({ kind: 'idle' });
    void (async () => {
      const result = await getPublishedAssistantPersonalityAction();
      if (gen !== loadGen.current) return;
      if (!result.ok) {
        setLoad({ kind: 'error', message: result.error });
        return;
      }
      if (!result.value) {
        setLoad({ kind: 'empty' });
        return;
      }
      const hydrated = withPersonalityDials(result.value.assistantConfig);
      setDraft(hydrated);
      setLoad({ kind: 'ready', baseline: hydrated });
    })();
  }, [open, reloadTick]);

  if (!canConfigure) return null;

  async function onSave() {
    if (!savable || !baseline) return;
    setSave({ kind: 'saving' });
    const result = await applyAssistantPersonalityAction(
      toClientPersonalityApply(draft, baseline),
    );
    if (!result.ok) {
      setSave({ kind: 'error', message: result.error });
      return;
    }
    const hydrated = withPersonalityDials(result.value.assistantConfig);
    setLoad({ kind: 'ready', baseline: hydrated });
    setDraft(hydrated);
    setSave({ kind: 'saved' });
  }

  function onDiscard() {
    if (!baseline) return;
    setDraft(baseline);
    setSave({ kind: 'idle' });
  }

  return (
    <>
      <button
        type="button"
        title="Personalidad del agente"
        aria-label="Personalidad del agente"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex h-8 w-8 items-center justify-center border border-border-subtle rounded-lg text-text-muted hover:bg-surface-alt hover:text-text-main transition-colors"
      >
        <Settings className="w-4 h-4" aria-hidden />
      </button>

      {typeof document !== 'undefined'
        ? createPortal(
            <div
              data-accent="sellium"
              className={`fixed inset-0 z-[100] flex items-center justify-center p-4 transition-opacity duration-200 ease-out ${
                open ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
              role="dialog"
              aria-modal={open ? 'true' : 'false'}
              aria-labelledby="agent-personality-title"
              inert={!open}
            >
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setOpen(false)}
                tabIndex={open ? 0 : -1}
                className="absolute inset-0 bg-slate-900/30"
              />
              <div
                className={`relative flex w-full max-w-lg max-h-[min(36rem,calc(100vh-2.5rem))] flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-2xl transition-transform duration-200 ease-out ${
                  open ? 'scale-100' : 'scale-[0.98]'
                }`}
              >
                <header className="shrink-0 px-5 pt-4 pb-3 flex items-start justify-between gap-3">
                  <h2
                    id="agent-personality-title"
                    className="font-display text-lg font-bold text-text-main"
                  >
                    Personalidad
                  </h2>
                  <button
                    ref={closeBtn}
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Cerrar personalidad"
                    tabIndex={open ? 0 : -1}
                    className="shrink-0 text-text-muted hover:text-text-main p-1.5 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <CloseIcon />
                  </button>
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
                  {load.kind === 'loading' || load.kind === 'idle' ? (
                    <PersonalitySkeleton />
                  ) : null}

                  {load.kind === 'error' ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-4 text-sm text-status-danger"
                    >
                      <p>{load.message}</p>
                      <button
                        type="button"
                        onClick={() => setReloadTick((n) => n + 1)}
                        className="mt-3 text-xs font-semibold underline underline-offset-2"
                      >
                        Reintentar
                      </button>
                    </div>
                  ) : null}

                  {load.kind === 'empty' ? (
                    <div className="rounded-xl border border-border-subtle bg-surface-alt p-4 text-sm text-text-main">
                      <p className="font-semibold">Todavía no hay un agente publicado.</p>
                      <p className="mt-1 text-text-muted">
                        Publicá una versión en Configuración → Agentes para
                        poder editar la personalidad desde acá.
                      </p>
                    </div>
                  ) : null}

                  {load.kind === 'ready' ? (
                    <div className="space-y-4">
                      {dirty ? (
                        <p
                          role="note"
                          className="text-xs text-status-warning bg-status-warning/10 border border-status-warning/40 rounded-lg px-3 py-2"
                        >
                          Cambios sin guardar.
                        </p>
                      ) : null}
                      {save.kind === 'error' ? (
                        <div
                          role="alert"
                          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-3 text-sm text-status-danger"
                        >
                          {save.message}
                        </div>
                      ) : null}
                      {save.kind === 'saved' ? (
                        <p
                          role="status"
                          className="text-xs font-semibold text-primary bg-primary-soft rounded-lg px-3 py-2"
                        >
                          Listo. El bot ya habla así.
                        </p>
                      ) : null}
                      <AgentPersonalityFields
                        value={draft}
                        onChange={(next) => {
                          setDraft(next);
                          if (save.kind === 'saved') setSave({ kind: 'idle' });
                        }}
                        disabled={save.kind === 'saving'}
                      />
                    </div>
                  ) : null}
                </div>

                {load.kind === 'ready' ? (
                  <footer className="shrink-0 px-5 py-3 border-t border-border-subtle flex items-center justify-end gap-2 bg-surface">
                    <button
                      type="button"
                      onClick={onDiscard}
                      disabled={!dirty || save.kind === 'saving'}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      Descartar
                    </button>
                    <button
                      type="button"
                      onClick={() => void onSave()}
                      disabled={!savable}
                      aria-busy={save.kind === 'saving' || undefined}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
                    >
                      {save.kind === 'saving' ? 'Guardando…' : 'Guardar'}
                    </button>
                  </footer>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function PersonalitySkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <div className="h-3 w-24 rounded bg-surface-alt" />
          <div className="h-9 rounded-lg bg-surface-alt" />
        </div>
      ))}
      <span className="sr-only">Cargando personalidad del agente</span>
    </div>
  );
}

function CloseIcon() {
  return (
    <svg
      className="w-4 h-4"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}
