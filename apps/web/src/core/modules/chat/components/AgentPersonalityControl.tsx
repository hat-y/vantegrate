'use client';

/**
 * Chat Console → agent personality gear.
 *
 * Inbox header for operators with `setup:manage` and `tool.assistant-runtime:execute` (what
 * the backend personality route requires). Opens a Sellium modal: name, tone, how it
 * speaks. Role / versions stay in Setup.
 */

import { SafeError, userMessage } from '@/core/lib/errors/userError';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import AgentPersonalityFields from '@/core/modules/chat/components/AgentPersonalityFields';
import {
  createDefaultAssistantConfig,
  hasEmptyRequiredAssistantFields,
  isAssistantConfigEqual,
  toClientPersonalityApply,
  withPersonalityDials,
} from '@/core/modules/assistant/components/assistantRuntimeHelpers';
import {
  applyAssistantPersonalityAction,
  getPublishedAssistantPersonalityAction,
} from '@/core/modules/assistant/lib/assistantPersonalityActions';
import { ASSISTANT_RUNTIME_GRANT } from '@/core/setup/permissions/featureCatalog';
import type { AssistantConfig } from '@/core/types/assistantRuntime';

const CONFIGURE_AGENT_GRANT = 'setup:manage';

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

type PersonalityLoad = Extract<LoadState, { kind: 'empty' | 'ready' | 'error' }>;

const PERSONALITY_QUERY_KEY = ['assistant-personality', 'published'] as const;

const LOAD_FAILED = 'No se pudo cargar la personalidad.';

async function loadPublishedPersonality(): Promise<PersonalityLoad> {
  const result = await getPublishedAssistantPersonalityAction();
  if (!result.ok) return { kind: 'error', message: userMessage(result.error, LOAD_FAILED) };
  if (!result.value) return { kind: 'empty' };
  return {
    kind: 'ready',
    baseline: withPersonalityDials(result.value.assistantConfig),
  };
}

export default function AgentPersonalityControl() {
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const canConfigure =
    !permsLoading &&
    permissions.has(CONFIGURE_AGENT_GRANT) &&
    permissions.has(ASSISTANT_RUNTIME_GRANT);

  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Unsaved edits; null means "show the loaded baseline" (derived, no effect).
  const [edited, setEdited] = useState<AssistantConfig | null>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);

  const personalityQuery = useQuery({
    queryKey: PERSONALITY_QUERY_KEY,
    queryFn: loadPublishedPersonality,
    enabled: open,
    staleTime: 0,
  });
  const saveMutation = useMutation({
    mutationFn: async (vars: { draft: AssistantConfig; baseline: AssistantConfig }) => {
      const result = await applyAssistantPersonalityAction(
        toClientPersonalityApply(vars.draft, vars.baseline),
      );
      if (!result.ok) throw new SafeError(result.error);
      return withPersonalityDials(result.value.assistantConfig);
    },
    onSuccess: (hydrated) => {
      queryClient.setQueryData<PersonalityLoad>(PERSONALITY_QUERY_KEY, {
        kind: 'ready',
        baseline: hydrated,
      });
      setEdited(null);
    },
  });

  let load: LoadState;
  if (personalityQuery.data) load = personalityQuery.data;
  else if (personalityQuery.isError)
    load = {
      kind: 'error',
      message: userMessage(personalityQuery.error, LOAD_FAILED),
    };
  else load = { kind: open ? 'loading' : 'idle' };

  const save: SaveState = saveMutation.isPending
    ? { kind: 'saving' }
    : saveMutation.isError
      ? { kind: 'error', message: userMessage(saveMutation.error, 'No se pudo guardar la personalidad.') }
      : saveMutation.isSuccess
        ? { kind: 'saved' }
        : { kind: 'idle' };

  const baseline = load.kind === 'ready' ? load.baseline : null;
  const draft = edited ?? baseline ?? createDefaultAssistantConfig();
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

  if (!canConfigure) return null;

  function onSave() {
    if (!savable || !baseline) return;
    saveMutation.mutate({ draft, baseline });
  }

  function onDiscard() {
    if (!baseline) return;
    setEdited(null);
    saveMutation.reset();
  }

  function onOpen() {
    // Every open starts from a fresh load and a clean draft.
    setEdited(null);
    saveMutation.reset();
    void queryClient.resetQueries({ queryKey: PERSONALITY_QUERY_KEY });
    setOpen(true);
  }

  return (
    <>
      <button
        type="button"
        title="Personalidad del agente"
        aria-label="Personalidad del agente"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center border border-border-subtle rounded-lg text-text-muted hover:bg-surface-alt hover:text-text-main transition-colors"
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
                        onClick={() => void personalityQuery.refetch()}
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
                          setEdited(next);
                          if (save.kind === 'saved') saveMutation.reset();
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
                      onClick={onSave}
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
