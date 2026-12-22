'use client';

import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { userMessage } from '@/core/lib/errors/userError';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VantiosCoreLayerDto,
  VantiosFieldDiffDto,
  VantiosProfileContentDto,
  VantiosProfileDto,
  VantiosProfileVersionDto,
  VantiosProfileVersionSummaryDto,
  VantiosReviewDto,
  VantiosTone,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { SetupPageHeader } from '@/core/setup/components/ui';
import { AdminApiError, PROFILE_KEY, VERSIONS_KEY, vantiosAdmin } from './adminClient';
import { DiffView } from './DiffView';
import { APP_LABELS, diffContents } from './lineDiff';
import { PromptAssemblyPanel, TONE_INSTRUCTIONS, formatTokens as n } from './PromptAssemblyPanel';
import { Segmented, StatusPill, Tabs, panelId, tabId } from './tabs';
import { Field, Section, btnPrimary, btn, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
const tone = (value: string) => value as VantiosTone;

const MAX_TEXT = 2000;
const MAX_ADDENDUM = 600;
const MAX_TOTAL = 8000;
const TONES: { value: VantiosTone; label: string; hint: string }[] = [
  { value: tone('cercano'), label: 'Cercano', hint: 'Voseo, frases cortas, un toque de calidez. «Dale, lo reviso».' },
  { value: tone('formal'), label: 'Formal', hint: 'Trato de usted, sin coloquialismos. «Procedo a verificarlo».' },
  { value: tone('directo'), label: 'Directo', hint: 'Solo el dato y el siguiente paso, sin vueltas.' },
];

const EMPTY_CONTENT: VantiosProfileContentDto = {
  about: '',
  glossary: '',
  businessRules: '',
  tone: tone('cercano'),
  toneNote: '',
  appAddenda: {},
  note: '',
};

const asJson = (content: VantiosProfileContentDto) => JSON.stringify(content);

/** The apps a tenant can license for VantiOS, with the module key of its licence (`modules` of `/me`). */
const APP_LICENCES: { slug: string; modules: readonly string[] }[] = [
  { slug: 'arconte', modules: ['arconte'] },
  { slug: 'sellium', modules: ['sellium-chat', 'sellium-orders'] },
];

const ME_MODULES_KEY = ['setup', 'vantios', 'me-modules'] as const;

/** Slugs of the apps the tenant is licensed for, from `/api/auth/me`; none until it loads (or if it fails). */
function useLicensedApps(): { apps: string[]; failed: boolean; retry: () => void } {
  const me = useQuery({
    queryKey: ME_MODULES_KEY,
    queryFn: async () => {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const body = (await res.json()) as { modules?: unknown };
      return Array.isArray(body.modules) ? body.modules.filter((m): m is string => typeof m === 'string') : [];
    },
    retry: false,
  });
  const modules = me.data ?? [];
  return {
    apps: APP_LICENCES.filter((a) => a.modules.some((m) => modules.includes(m))).map((a) => a.slug),
    failed: me.isError,
    retry: () => void me.refetch(),
  };
}

const BA_ZONE = 'America/Argentina/Buenos_Aires';

/** `3 dic` in Buenos Aires time, whatever the browser's zone. */
function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', timeZone: BA_ZONE });
}

/** `3 dic, 12:00` in Buenos Aires time. */
function dateTime(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('es-AR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: BA_ZONE,
  });
}

function Counter({ id, value, max }: { id: string; value: string; max: number }) {
  const over = value.length > max;
  return (
    <p
      id={id}
      className={`text-right text-xs tabular-nums ${over ? 'font-semibold text-status-danger' : value.length >= max * 0.9 ? 'text-status-warning' : 'text-text-muted'}`}
    >
      {value.length} / {max}
      {over ? ` · te pasás por ${value.length - max}` : ''}
    </p>
  );
}

function PageHeader({ tenantName, actions }: { tenantName: string; actions?: React.ReactNode }) {
  return (
    <SetupPageHeader
      crumbs={[
        { label: 'Configuración', href: '/setup' },
        { label: 'VantiOS' },
        { label: 'Instrucciones por cliente' },
      ]}
      title="Instrucciones por cliente"
      description={`Lo que VantiOS tiene que saber de ${tenantName} para responder como alguien de la casa. Escribís el borrador, revisás al lado cómo queda armado el prompt completo y recién ahí lo publicás.`}
      actions={actions}
    />
  );
}

function ReviewPanel({
  review,
  hasDraft,
  failed,
  onRetry,
}: {
  review: VantiosReviewDto | null;
  hasDraft: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  return (
    <Section id="checks" title="Revisión antes de publicar" description="Se actualiza mientras escribís.">
      <div aria-live="polite">
        {!hasDraft ? (
          <p className="text-sm text-text-muted">Todavía no hay cambios para revisar.</p>
        ) : !review && failed ? (
          <LoadFailure message="No se pudo revisar el borrador." onRetry={onRetry} />
        ) : !review ? (
          <p className="text-sm text-text-muted">Revisando…</p>
        ) : (
          <ul className="space-y-2" aria-label="Resultados de la revisión">
            {review.checks.map((check, i) => {
              const warn = (check.severity as string) === 'warning';
              const ok = (check.severity as string) === 'ok';
              return (
                <li
                  key={i}
                  className={`rounded-lg border p-2.5 text-sm ${
                    warn
                      ? 'border-status-warning/40 bg-status-warning/10 text-text-main'
                      : 'border-border-subtle text-text-main'
                  }`}
                >
                  <span className={`mr-1.5 font-semibold ${warn ? 'text-status-warning' : ok ? 'text-status-success' : 'text-status-info'}`}>
                    {warn ? 'Aviso:' : ok ? 'Bien:' : 'Info:'}
                  </span>
                  {check.message}
                  {check.excerpt ? (
                    <q className="mt-1 block font-mono text-xs text-text-muted">{check.excerpt}</q>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0 fill-none stroke-current stroke-2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

/**
 * «Lo que ya trae VantiOS» (S23): the fixed read-only layers every client shares (core + licensed
 * app bases), showing their exact prompt text, estimated token count and copy action.
 */
function CommonLayers({ coreLayers }: { coreLayers: readonly VantiosCoreLayerDto[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const toggle = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const copyContent = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <Section
      id="trae"
      title="Lo que ya trae VantiOS"
      description="Viene igual para todos los clientes y no se edita desde acá. Lo tuyo se suma encima."
    >
      <ul className="space-y-2.5" aria-label="Capas comunes de VantiOS">
        {coreLayers.map((layer) => {
          const isOpen = Boolean(expanded[layer.key]);
          const preId = `core-layer-text-${layer.key}`;
          return (
            <li
              key={layer.key}
              className="overflow-hidden rounded-lg border border-border-subtle bg-surface-alt"
            >
              <div className="flex flex-wrap items-start gap-3 p-3">
                <span className="mt-0.5 text-text-muted">
                  <LockIcon />
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <h3 className="font-semibold text-text-main">{layer.title}</h3>
                  <p className="text-text-muted">{layer.description}</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={btn}
                      aria-expanded={isOpen}
                      aria-controls={preId}
                      onClick={() => toggle(layer.key)}
                    >
                      {isOpen ? 'Ocultar texto completo' : 'Ver texto completo'}
                    </button>
                    <button
                      type="button"
                      className={btn}
                      aria-label={`Copiar texto de ${layer.title}`}
                      onClick={() => copyContent(layer.key, layer.content)}
                    >
                      {copiedKey === layer.key ? '¡Copiado!' : 'Copiar'}
                    </button>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <StatusPill tone="neutral">{layer.locked ? 'Bloqueado' : 'Solo lectura'}</StatusPill>
                  <span className="text-xs tabular-nums text-text-muted">~{n(layer.tokensEstimate)} tokens</span>
                </div>
              </div>
              {isOpen ? (
                <pre
                  id={preId}
                  className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words border-t border-border-subtle bg-surface p-3.5 font-mono text-xs leading-relaxed text-text-main"
                >
                  {layer.content}
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-text-muted">
        Acá ves el texto exacto y el peso estimado en tokens de cada capa fija (solo lectura para administradores). Las
        herramientas que el modelo ve dependen de los permisos de quien pregunta; ninguna instrucción puede sumarlas.
      </p>
    </Section>
  );
}

/** «Versiones» (artboard 02): a button that opens the history; each version can be diffed and restored. */
function VersionsMenu({
  versions,
  loading,
  failed,
  onRetry,
  onRestore,
  restoring,
}: {
  versions: VantiosProfileVersionSummaryDto[] | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onRestore: (version: number) => Promise<void>;
  restoring: number | null;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [open, setOpen] = useState<Record<number, VantiosFieldDiffDto[] | 'loading' | 'error'>>({});
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  const toggle = async (index: number) => {
    if (!versions) return;
    const v = versions[index];
    if (open[v.version]) {
      setOpen((prev) => {
        const next = { ...prev };
        delete next[v.version];
        return next;
      });
      return;
    }
    setOpen((prev) => ({ ...prev, [v.version]: 'loading' }));
    try {
      if (v.status === 'draft') {
        const diff = await vantiosAdmin.getDraftDiff();
        setOpen((prev) => ({ ...prev, [v.version]: diff.fields }));
        return;
      }
      const older = versions.slice(index + 1).find((x) => x.status !== 'draft');
      const [current, previous] = await Promise.all([
        vantiosAdmin.getVersion(v.version),
        older ? vantiosAdmin.getVersion(older.version) : Promise.resolve(null),
      ]);
      setOpen((prev) => ({ ...prev, [v.version]: diffContents(previous?.content ?? null, current.content) }));
    } catch {
      setOpen((prev) => ({ ...prev, [v.version]: 'error' }));
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        className={btn}
        aria-expanded={menuOpen}
        aria-controls="versiones"
        onClick={() => setMenuOpen((o) => !o)}
      >
        Versiones
      </button>
      {menuOpen ? (
        <div
          id="versiones"
          role="dialog"
          aria-labelledby="h-versiones"
          aria-describedby="d-versiones"
          className="absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-xl border border-border-subtle bg-surface p-4 shadow-modal"
        >
          <div>
            <h2 id="h-versiones" className="text-sm font-semibold text-text-main">
              Historial de versiones
            </h2>
            <p id="d-versiones" className="text-xs text-text-muted">
              Cada publicación queda guardada. Volver a una versión la copia al borrador (reemplaza lo que hay ahora)
              y no publica nada.
            </p>
          </div>
          {loading ? (
            <p className="text-sm text-text-muted">Cargando versiones…</p>
          ) : failed ? (
            <LoadFailure message="No se pudo cargar el historial de versiones." onRetry={onRetry} />
          ) : !versions || versions.length === 0 ? (
            <p className="text-sm text-text-muted">Todavía no hay versiones.</p>
          ) : (
            <ul className="space-y-3">
              {versions.map((v, index) => {
                const state = open[v.version];
                const diffId = `diff-v${v.version}`;
                return (
                  <li key={v.version} className="space-y-2 rounded-lg border border-border-subtle p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-sm text-text-main">v{v.version}</b>
                      <StatusPill tone={v.status === 'draft' ? 'warn' : v.status === 'published' ? 'ok' : 'neutral'}>
                        {v.status === 'draft' ? 'Borrador' : v.status === 'published' ? 'Publicada' : 'Anterior'}
                      </StatusPill>
                      <span className="text-xs text-text-muted">
                        {shortDate(v.publishedAt ?? v.createdAt)}
                        {v.createdByName ? `, por ${v.createdByName}` : ''}
                      </span>
                    </div>
                    {v.note ? <p className="text-sm text-text-main">{v.note}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={btn}
                        aria-expanded={Boolean(state)}
                        aria-controls={diffId}
                        aria-label={`${state ? 'Ocultar cambios' : 'Ver cambios'} de la v${v.version}`}
                        onClick={() => void toggle(index)}
                      >
                        {state ? 'Ocultar cambios' : 'Ver cambios'}
                      </button>
                      {v.status !== 'draft' ? (
                        <button
                          type="button"
                          className={btn}
                          disabled={restoring !== null}
                          aria-label={`Volver a esta versión v${v.version}`}
                          onClick={() => {
                            void onRestore(v.version).then(() => {
                              setMenuOpen(false);
                              buttonRef.current?.focus();
                            });
                          }}
                        >
                          Volver a esta versión
                        </button>
                      ) : null}
                    </div>
                    {state === 'loading' ? (
                      <p className="text-xs text-text-muted">Cargando cambios…</p>
                    ) : state === 'error' ? (
                      <p role="alert" className="text-xs text-status-danger">
                        No se pudieron cargar los cambios.
                      </p>
                    ) : state ? (
                      <DiffView id={diffId} fields={state} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type EditorTab = 'negocio' | 'reglas' | 'tono';
type RulesScope = 'generales' | string;

const errorsIn = (errors: Record<string, string>, ...pointers: string[]) =>
  Object.keys(errors).some((p) => pointers.some((q) => p === q || p.startsWith(`${q}/`)));

function ProfileEditor({
  profile,
  tenantName,
  debounceMs,
}: {
  profile: VantiosProfileDto;
  tenantName: string;
  debounceMs: number;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const licensedApps = useLicensedApps();
  const [published, setPublished] = useState(profile.published);
  const [draft, setDraft] = useState(profile.draft);
  const [content, setContent] = useState<VantiosProfileContentDto>(
    profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [review, setReview] = useState<VantiosReviewDto | null>(null);
  const [reviewFailed, setReviewFailed] = useState(false);
  const [draftDiff, setDraftDiff] = useState<VantiosFieldDiffDto[] | 'loading' | 'error' | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [editorTab, setEditorTab] = useState<EditorTab>('negocio');
  const [scope, setScope] = useState<RulesScope>('generales');

  const versions = useQuery({ queryKey: VERSIONS_KEY, queryFn: vantiosAdmin.listVersions, retry: false });

  const contentRef = useRef(content);
  const baselineRef = useRef(asJson(profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT));
  const draftRef = useRef(draft);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);

  const refreshReview = useCallback(async () => {
    try {
      setReview(await vantiosAdmin.review());
      setReviewFailed(false);
    } catch {
      setReview(null);
      setReviewFailed(true);
    }
  }, []);

  // Review of a draft that already existed when the page opened.
  useEffect(() => {
    if (!profile.draft) return;
    let cancelled = false;
    vantiosAdmin
      .review()
      .then((fresh) => {
        if (!cancelled) setReview(fresh);
      })
      .catch(() => {
        if (!cancelled) setReviewFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [profile.draft]);

  const adopt = useCallback((version: VantiosProfileVersionDto | undefined) => {
    draftRef.current = version;
    setDraft(version);
    if (version) {
      baselineRef.current = asJson(version.content);
    }
  }, []);

  /** Saves the draft when the text differs from what is stored. Resolves `false` if it failed. */
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (savingRef.current) await savingRef.current;
    const sending = contentRef.current;
    if (asJson(sending) === baselineRef.current) return true;
    const job = (async () => {
      setSaveState('saving');
      try {
        const saved = await vantiosAdmin.putDraft(sending);
        adopt(saved);
        setErrors({});
        setSaveState('saved');
        void refreshReview();
        void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
        return true;
      } catch (err) {
        setSaveState('error');
        if (err instanceof AdminApiError) setErrors(err.fieldErrors);
        return false;
      }
    })();
    savingRef.current = job;
    const ok = await job;
    savingRef.current = null;
    return ok;
  }, [adopt, queryClient, refreshReview]);

  const edit = (patch: Partial<VantiosProfileContentDto>, pointer: string) => {
    const next = { ...contentRef.current, ...patch };
    contentRef.current = next;
    setContent(next);
    setDraftDiff(null);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([p]) => p !== pointer)));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveNow(), debounceMs);
  };

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const reload = async () => {
    const fresh = await vantiosAdmin.getProfile();
    setPublished(fresh.published);
    adopt(fresh.draft);
    queryClient.setQueryData(PROFILE_KEY, fresh);
    await queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
    return fresh;
  };

  const publish = async () => {
    if (publishing) return;
    if (!(await saveNow())) {
      toast({ title: 'No se pudo guardar el borrador. Revisá los campos marcados.', type: 'error' });
      return;
    }
    const target = draftRef.current;
    if (!target) return;
    const warnings = review?.hasWarnings === true;
    const ok = await showConfirm({
      title: `¿Publicar v${target.version}?`,
      description: `Publicar v${target.version}: cambia cómo responde VantiOS para los usuarios de ${tenantName}.`,
      message: (
        <>
          <p>
            Publicar v{target.version}: cambia cómo responde VantiOS para los usuarios de {tenantName}.
          </p>
          {warnings ? (
            <p className="mt-2 text-status-warning">
              La revisión tiene avisos. Podés publicar igual o corregirlos antes.
            </p>
          ) : null}
          <p className="mt-2 text-text-muted">
            {published ? `Si algo sale mal, volvés a la v${published.version} desde «Versiones».` : null}
          </p>
        </>
      ),
      confirmLabel: `Publicar v${target.version}`,
    });
    if (!ok) return;
    setPublishing(true);
    try {
      const result = await vantiosAdmin.publish();
      await reload();
      setReview(null);
      setSaveState('idle');
      toast({ title: `Publicada la v${result.version}`, type: 'success' });
    } catch (err) {
      toast({
        title: 'No se pudo publicar.',
        description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setPublishing(false);
    }
  };

  const restore = async (version: number) => {
    setRestoring(version);
    try {
      const restored = await vantiosAdmin.restore(version);
      contentRef.current = restored.content;
      setContent(restored.content);
      setErrors({});
      adopt(restored);
      setDraftDiff(null);
      void refreshReview();
      void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
      toast({ title: `Se copió la v${version} al borrador. Revisala y publicala.`, type: 'success' });
    } catch (err) {
      toast({
        title: 'No se pudo volver a esa versión.',
        description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setRestoring(null);
    }
  };

  const showDraftDiff = async () => {
    setDraftDiff('loading');
    try {
      await saveNow();
      setDraftDiff((await vantiosAdmin.getDraftDiff()).fields);
    } catch {
      setDraftDiff('error');
    }
  };

  const addendum = (slug: string) => content.appAddenda[slug] ?? '';
  const appsWithAddendum = licensedApps.apps;
  const totalChars =
    content.about.length +
    content.glossary.length +
    content.businessRules.length +
    content.toneNote.length +
    Object.values(content.appAddenda).reduce((sum, text) => sum + text.length, 0);
  const overTotal = totalChars > MAX_TOTAL;

  const flagFor = (over: boolean, ...pointers: string[]) => (over || errorsIn(errors, ...pointers) ? 'Se pasa' : undefined);
  const aboutOver = content.about.length > MAX_TEXT || content.glossary.length > MAX_TEXT;
  const rulesOver =
    content.businessRules.length > MAX_TEXT || Object.values(content.appAddenda).some((t) => t.length > MAX_ADDENDUM);
  const toneOver = content.toneNote.length > MAX_TEXT;

  const scopeOptions: { id: RulesScope; label: string }[] = [
    { id: 'generales', label: 'Generales' },
    ...appsWithAddendum.map((slug) => ({ id: slug, label: `Solo ${APP_LABELS[slug] ?? slug}` })),
  ];
  const activeScope = scopeOptions.some((o) => o.id === scope) ? scope : 'generales';

  const statusMeta = (
    <>
      {draft ? (
        <StatusPill tone="warn">Borrador v{draft.version} · sin publicar</StatusPill>
      ) : (
        <StatusPill tone="neutral">Sin cambios sin publicar</StatusPill>
      )}
      {draft ? (
        <span className="text-sm text-text-muted">
          {draft.createdByName ? `Lo está editando ${draft.createdByName}` : 'Último cambio'} · {dateTime(draft.createdAt)}
        </span>
      ) : null}
      <span className="text-sm text-text-muted">
        {published ? (
          <>
            Hoy usan la <b className="text-text-main">v{published.version}</b>, publicada el {shortDate(published.publishedAt)}
            {published.createdByName ? `, por ${published.createdByName}` : ''}
          </>
        ) : (
          'Todavía no hay versión publicada'
        )}
      </span>
      {saveState === 'saving' ? (
        <span className="text-sm text-text-muted">Guardando…</span>
      ) : saveState === 'error' ? (
        <span className="text-sm font-medium text-status-danger">No se pudo guardar el borrador.</span>
      ) : saveState === 'saved' ? (
        <span className="text-sm text-text-muted">Guardado automáticamente.</span>
      ) : null}
    </>
  );

  return (
    <>
      <PageHeader
        tenantName={tenantName}
        actions={
          <VersionsMenu
            versions={versions.data}
            loading={versions.isPending}
            failed={versions.isError}
            onRetry={() => void versions.refetch()}
            onRestore={restore}
            restoring={restoring}
          />
        }
      />

      <div
        role="status"
        aria-label="Estado del borrador"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border-subtle bg-surface px-4 py-3"
      >
        {statusMeta}
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_24rem] xl:items-start">
        <div className="min-w-0 space-y-5">
          <section aria-label="Editor del borrador" className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
            <Tabs<EditorTab>
              label="Bloques del perfil"
              prefix="ed"
              value={editorTab}
              onChange={setEditorTab}
              tabs={[
                { id: 'negocio', label: 'Sobre el negocio', flag: flagFor(aboutOver, '/about', '/glossary') },
                { id: 'reglas', label: 'Reglas', flag: flagFor(rulesOver, '/businessRules', '/appAddenda') },
                { id: 'tono', label: 'Tono', flag: flagFor(toneOver, '/tone', '/toneNote') },
              ]}
            />

            {editorTab === 'negocio' ? (
              <div role="tabpanel" id={panelId('ed', 'negocio')} aria-labelledby={tabId('ed', 'negocio')} className="space-y-4 p-4 sm:p-5">
                <Field
                  id="f-about"
                  label="Quiénes somos"
                  hint="Rubro, a qué se dedica la empresa y cómo trabaja. VantiOS lo lee antes de cada respuesta."
                  error={errors['/about']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={8}
                        className={inputClass}
                        value={content.about}
                        onChange={(e) => edit({ about: e.target.value }, '/about')}
                      />
                      <Counter id="f-about-count" value={content.about} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
                <Field
                  id="f-glossary"
                  label="Palabras propias"
                  hint="Siglas y palabras que usa tu equipo y VantiOS podría no entender. Una por línea: palabra = qué significa. Por ejemplo: OC = orden de compra"
                  error={errors['/glossary']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={6}
                        className={`${inputClass} font-mono`}
                        value={content.glossary}
                        onChange={(e) => edit({ glossary: e.target.value }, '/glossary')}
                      />
                      <Counter id="f-glossary-count" value={content.glossary} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
              </div>
            ) : null}

            {editorTab === 'reglas' ? (
              <div role="tabpanel" id={panelId('ed', 'reglas')} aria-labelledby={tabId('ed', 'reglas')} className="space-y-4 p-4 sm:p-5">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-text-main">Para qué se aplican</p>
                  <Segmented<RulesScope>
                    label="Alcance de las reglas"
                    options={scopeOptions}
                    value={activeScope}
                    onChange={setScope}
                  />
                </div>
                {activeScope === 'generales' ? (
                  <Field
                    id="f-rules"
                    label="Reglas generales"
                    hint="Una por línea. Valen en todas las apps. Sirven para explicar y contextualizar; no otorgan permisos."
                    error={errors['/businessRules']}
                  >
                    {(aria) => (
                      <>
                        <textarea
                          {...aria}
                          rows={8}
                          className={inputClass}
                          value={content.businessRules}
                          onChange={(e) => edit({ businessRules: e.target.value }, '/businessRules')}
                        />
                        <Counter id="f-rules-count" value={content.businessRules} max={MAX_TEXT} />
                      </>
                    )}
                  </Field>
                ) : (
                  <Field
                    key={activeScope}
                    id={`f-addendum-${activeScope}`}
                    label={`Reglas solo para ${APP_LABELS[activeScope] ?? activeScope}`}
                    hint={`Se suman a la base de ${APP_LABELS[activeScope] ?? activeScope} solo cuando la persona pregunta desde esa app. Hasta ${MAX_ADDENDUM} caracteres.`}
                    error={errors[`/appAddenda/${activeScope}`]}
                  >
                    {(aria) => (
                      <>
                        <textarea
                          {...aria}
                          rows={5}
                          className={inputClass}
                          value={addendum(activeScope)}
                          onChange={(e) =>
                            edit(
                              { appAddenda: { ...contentRef.current.appAddenda, [activeScope]: e.target.value } },
                              `/appAddenda/${activeScope}`,
                            )
                          }
                        />
                        <Counter id={`f-addendum-${activeScope}-count`} value={addendum(activeScope)} max={MAX_ADDENDUM} />
                      </>
                    )}
                  </Field>
                )}
              </div>
            ) : null}

            {editorTab === 'tono' ? (
              <div role="tabpanel" id={panelId('ed', 'tono')} aria-labelledby={tabId('ed', 'tono')} className="space-y-4 p-4 sm:p-5">
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-text-main">Tono de las respuestas</legend>
                  <p className="text-xs text-text-muted">El voseo ya viene en el núcleo.</p>
                  {TONES.map((t) => (
                    <label
                      key={t.value}
                      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border-subtle p-3 hover:border-border-strong has-[:checked]:border-primary has-[:checked]:bg-primary-soft has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
                    >
                      <input
                        type="radio"
                        name="tone"
                        value={t.value}
                        checked={content.tone === t.value}
                        onChange={() => edit({ tone: t.value }, '/tone')}
                        className="mt-1 accent-primary"
                      />
                      <span className="text-sm">
                        <b className="block text-text-main">{t.label}</b>
                        <span className="text-xs text-text-muted">{t.hint}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div
                  aria-live="polite"
                  className="rounded-lg border border-status-info/40 bg-status-info/10 p-3 text-xs text-status-info"
                >
                  <b className="mb-1 block font-semibold">Instrucción real que recibe el modelo</b>
                  <span>{TONE_INSTRUCTIONS[content.tone] ?? content.tone}</span>
                </div>
                <Field
                  id="f-tone-note"
                  label="Nota de tono (opcional)"
                  hint="Si querés, aclarale algo puntual."
                  error={errors['/toneNote']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={3}
                        className={inputClass}
                        value={content.toneNote}
                        onChange={(e) => edit({ toneNote: e.target.value }, '/toneNote')}
                      />
                      <Counter id="f-tone-note-count" value={content.toneNote} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle bg-surface-alt px-4 py-3 text-xs text-text-muted sm:px-5">
              <span>
                <b className="tabular-nums text-text-main">{n(totalChars)}</b> de {n(MAX_TOTAL)} caracteres en total
              </span>
              {overTotal ? (
                <StatusPill tone="warn">
                  Pasa los {n(MAX_TOTAL)}: se puede publicar, pero cuesta más en cada respuesta
                </StatusPill>
              ) : (
                <span>Pasados los {n(MAX_TOTAL)} solo te avisamos.</span>
              )}
            </div>

            <div className="space-y-3 border-t border-border-subtle p-4 sm:p-5">
              <Field
                id="f-note"
                label="Qué cambió en esta versión (opcional)"
                hint="Se ve en el historial de versiones."
                error={errors['/note']}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    className={inputClass}
                    value={content.note}
                    onChange={(e) => edit({ note: e.target.value }, '/note')}
                  />
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={btn} disabled={!draft} onClick={() => void showDraftDiff()}>
                  Ver cambios del borrador
                </button>
                <span className="flex-1" />
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={!draft || publishing}
                  aria-busy={publishing}
                  onClick={() => void publish()}
                >
                  {publishing ? 'Publicando…' : 'Publicar'}
                </button>
              </div>
              {draftDiff === 'loading' ? (
                <p className="text-sm text-text-muted">Cargando cambios…</p>
              ) : draftDiff === 'error' ? (
                <p role="alert" className="text-sm text-status-danger">
                  No se pudieron cargar los cambios del borrador.
                </p>
              ) : draftDiff ? (
                <DiffView fields={draftDiff} />
              ) : null}
            </div>
          </section>

          <ReviewPanel
            review={review}
            hasDraft={Boolean(draft)}
            failed={reviewFailed}
            onRetry={() => void refreshReview()}
          />
          {licensedApps.failed ? (
            <LoadFailure
              message="No se pudieron cargar las apps de tu organización, así que faltan sus instrucciones."
              onRetry={licensedApps.retry}
            />
          ) : null}
          <CommonLayers coreLayers={profile.coreLayers ?? []} />
        </div>

        <section
          aria-label="Cómo se arma el prompt"
          className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface xl:sticky xl:top-0"
        >
          <PromptAssemblyPanel
            coreLayers={profile.coreLayers ?? []}
            nucleoVersion={profile.nucleoVersion}
            content={content}
            profileSource={draft ? 'draft' : published ? 'published' : 'none'}
          />
        </section>
      </div>
      {dialog}
    </>
  );
}

/**
 * Setup → VantiOS → Instrucciones por cliente (artboard 02, S23): the draft editor in three
 * blocks with autosave, the draft status strip, what VantiOS already brings (read-only viewer),
 * review before publishing, versions, and the live «Cómo se arma el prompt» auditor.
 */
export function VantiosInstructionsPage({
  debounceMs = 800,
}: {
  /** Pause after the last keystroke before the draft is saved and reviewed. */
  debounceMs?: number;
}) {
  const query = useQuery({ queryKey: PROFILE_KEY, queryFn: vantiosAdmin.getProfile, retry: false });
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
  /** The tenant's own name, from the profile; generic until it loads. */
  const tenantName = query.data?.tenantName || 'tu organización';

  return (
    <div className="space-y-5">
      {query.data ? (
        <ProfileEditor profile={query.data} tenantName={tenantName} debounceMs={debounceMs} />
      ) : (
        <>
          <PageHeader tenantName={tenantName} />
          {query.isPending ? (
            <p className="text-sm text-text-muted">Cargando instrucciones…</p>
          ) : forbidden ? (
            <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
              No tenés permiso para editar las instrucciones de VantiOS.
            </p>
          ) : (
            <div
              role="alert"
              className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
            >
              <p>{userMessage(query.error, 'No se pudieron cargar las instrucciones.')}</p>
              <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
                Reintentar
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
