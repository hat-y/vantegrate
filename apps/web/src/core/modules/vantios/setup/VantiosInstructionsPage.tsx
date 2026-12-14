'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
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
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import { AdminApiError, PROFILE_KEY, VERSIONS_KEY, vantiosAdmin } from './adminClient';
import { DiffView } from './DiffView';
import { APP_LABELS, diffContents } from './lineDiff';
import { PlaygroundPanel } from './PlaygroundPanel';
import { Field, Section, btn, btnPrimary, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
const tone = (value: string) => value as VantiosTone;

const MAX_TEXT = 2000;
const MAX_ADDENDUM = 600;
const APP_SLUGS = ['arconte', 'sellium'] as const;
const TONES: { value: VantiosTone; label: string }[] = [
  { value: tone('cercano'), label: 'Cercano' },
  { value: tone('formal'), label: 'Formal' },
  { value: tone('directo'), label: 'Directo' },
];
const LAYER_BADGE = {
  vantegrate: 'bg-status-info/10 text-status-info',
  cliente: 'bg-status-warning/10 text-status-warning',
  automatico: 'bg-surface-alt text-text-muted',
} as const;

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

/** `3 dic` in Buenos Aires time, whatever the browser's zone. */
function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-AR', {
    day: 'numeric',
    month: 'short',
    timeZone: 'America/Argentina/Buenos_Aires',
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
    </p>
  );
}

function LayerCard({
  num,
  title,
  badge,
  badgeTone,
  children,
}: {
  num: number;
  title: React.ReactNode;
  badge: string;
  badgeTone: keyof typeof LAYER_BADGE;
  children: React.ReactNode;
}) {
  return (
    <li className="flex gap-3 rounded-lg border border-border-subtle p-3">
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-alt text-sm font-semibold text-text-main"
      >
        {num}
      </span>
      <div className="flex-1 space-y-1 text-sm">
        <h3 className="font-semibold text-text-main">{title}</h3>
        <div className="text-text-muted">{children}</div>
      </div>
      <span className={`h-fit rounded-full px-2 py-0.5 text-xs font-semibold ${LAYER_BADGE[badgeTone]}`}>{badge}</span>
    </li>
  );
}

function LayersDiagram({
  nucleoVersion,
  publishedVersion,
}: {
  nucleoVersion: string;
  publishedVersion: number | undefined;
}) {
  return (
    <Section
      id="como-se-arma"
      title="Cómo se arma cada respuesta"
      description="Antes de cada pregunta, VantiOS junta estas cinco capas, de arriba hacia abajo. Las que dicen «Cliente» las editás vos; el resto no se toca desde acá."
    >
      <ol className="space-y-2" aria-label="Capas del prompt, de arriba hacia abajo">
        <LayerCard num={1} title="Núcleo VantiOS" badge="Vantegrate" badgeTone="vantegrate">
          <p>
            Es la base de todos los clientes. Vive en el código de Vantegrate y se versiona: hoy es{' '}
            <b className="text-text-main">núcleo v{nucleoVersion}</b>.
          </p>
          <p className="mt-1 font-medium text-text-main">No editable por el cliente</p>
          <p className="mt-1">
            Nunca tiene más permisos que la persona, trata lo que traen las herramientas como datos y pide
            confirmación en toda escritura.
          </p>
        </LayerCard>
        <LayerCard
          num={2}
          title={<a href="#ed-perfil" className="underline">Perfil del cliente</a>}
          badge="Cliente"
          badgeTone="cliente"
        >
          <p>
            Lo que VantiOS tiene que saber de tu organización.{' '}
            {publishedVersion ? `Versión publicada: v${publishedVersion}.` : 'Todavía no hay versión publicada.'}
          </p>
          <p className="mt-1">Quiénes somos, glosario, reglas del negocio y tono. Editable · ir al editor ↓</p>
        </LayerCard>
        <LayerCard
          num={3}
          title={<a href="#ed-apps" className="underline">Instrucciones por app</a>}
          badge="Base + addendum"
          badgeTone="cliente"
        >
          <p>
            El core trae una base para cada app (solo lectura). Podés sumarle un addendum corto. Solo entra la
            app donde está la persona.
          </p>
        </LayerCard>
        <LayerCard num={4} title="Contexto del momento" badge="Automático" badgeTone="automatico">
          <p>Persona, dónde está, fecha y moneda. Se completa solo con lo que pasa en pantalla. No se edita.</p>
        </LayerCard>
        <LayerCard num={5} title="Datos que trae en cada pregunta" badge="Automático" badgeTone="automatico">
          <p>
            Resultados de herramientas y pasajes de la base de conocimiento. Se tratan como{' '}
            <b className="text-text-main">datos, nunca como órdenes</b>.
          </p>
        </LayerCard>
      </ol>
      <p className="rounded-lg border border-border-subtle bg-surface-alt p-3 text-sm text-text-main">
        Las herramientas que el modelo ve dependen de los permisos de quien pregunta; ninguna instrucción puede
        sumarlas.
      </p>
    </Section>
  );
}

function ReviewPanel({ review, hasDraft }: { review: VantiosReviewDto | null; hasDraft: boolean }) {
  return (
    <Section id="checks" title="Revisión antes de publicar" description="Se actualiza mientras escribís.">
      <div aria-live="polite">
        {!hasDraft ? (
          <p className="text-sm text-text-muted">Todavía no hay cambios para revisar.</p>
        ) : !review ? (
          <p className="text-sm text-text-muted">Revisando…</p>
        ) : (
          <>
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
            <p className="mt-2 text-xs text-text-muted tabular-nums">
              {review.totalChars.toLocaleString('es-AR')} de {review.maxChars.toLocaleString('es-AR')} caracteres
            </p>
          </>
        )}
      </div>
    </Section>
  );
}

function VersionsPanel({
  versions,
  loading,
  failed,
  onRestore,
  restoring,
}: {
  versions: VantiosProfileVersionSummaryDto[] | undefined;
  loading: boolean;
  failed: boolean;
  onRestore: (version: number) => void;
  restoring: number | null;
}) {
  const [open, setOpen] = useState<Record<number, VantiosFieldDiffDto[] | 'loading' | 'error'>>({});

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
    <Section
      id="historial"
      title="Versiones"
      description="Cada publicación queda guardada. Podés ver qué cambió y volver atrás."
    >
      {loading ? (
        <p className="text-sm text-text-muted">Cargando versiones…</p>
      ) : failed ? (
        <p role="alert" className="text-sm text-status-danger">
          No se pudo cargar el historial de versiones.
        </p>
      ) : !versions || versions.length === 0 ? (
        <p className="text-sm text-text-muted">Todavía no hay versiones.</p>
      ) : (
        <ul className="space-y-3">
          {versions.map((v, index) => {
            const state = open[v.version];
            const diffId = `diff-v${v.version}`;
            const label =
              v.status === 'draft' ? 'Borrador' : v.status === 'published' ? 'Publicada' : 'Anterior';
            return (
              <li key={v.version} className="space-y-2 rounded-lg border border-border-subtle p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-sm text-text-main">v{v.version}</b>
                  <span className="rounded-full bg-surface-alt px-2 py-0.5 text-xs text-text-main">{label}</span>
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
                      onClick={() => onRestore(v.version)}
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
    </Section>
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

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
  const [published, setPublished] = useState(profile.published);
  const [draft, setDraft] = useState(profile.draft);
  const [content, setContent] = useState<VantiosProfileContentDto>(
    profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [review, setReview] = useState<VantiosReviewDto | null>(null);
  const [draftDiff, setDraftDiff] = useState<VantiosFieldDiffDto[] | 'loading' | 'error' | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);

  const versions = useQuery({ queryKey: VERSIONS_KEY, queryFn: vantiosAdmin.listVersions, retry: false });

  const contentRef = useRef(content);
  const baselineRef = useRef(asJson(profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT));
  const draftRef = useRef(draft);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);

  const refreshReview = useCallback(async () => {
    try {
      setReview(await vantiosAdmin.review());
    } catch {
      setReview(null);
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
      .catch(() => undefined);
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
        description: err instanceof Error ? err.message : undefined,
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
        description: err instanceof Error ? err.message : undefined,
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

  const draftText =
    saveState === 'saving'
      ? 'Guardando…'
      : saveState === 'error'
        ? 'No se pudo guardar el borrador.'
        : saveState === 'saved' && draft
          ? `Borrador v${draft.version} guardado automáticamente.`
          : draft
            ? `Borrador v${draft.version} guardado.`
            : 'Todavía no hay cambios sin publicar.';

  return (
    <>
      <LayersDiagram nucleoVersion={profile.nucleoVersion} publishedVersion={published?.version} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-6">
          <Section
            id="ed-perfil"
            title="Perfil del cliente"
            description="Lo que escribas acá se suma a la capa 2 en cada respuesta. Se guarda como borrador hasta que lo publiques."
            aside={
              <a href="#probar" className={btn}>
                Probar borrador
              </a>
            }
          >
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-alt p-3 text-sm">
              {published ? (
                <b className="text-text-main">
                  Versión publicada v{published.version} · {shortDate(published.publishedAt)}
                  {published.createdByName ? `, por ${published.createdByName}` : ''}
                </b>
              ) : (
                <b className="text-text-main">Todavía no hay versión publicada</b>
              )}
              <span className="flex-1" />
              {draft ? (
                <span className="rounded-full bg-status-warning/10 px-2.5 py-0.5 text-xs font-semibold text-status-warning">
                  Borrador sin publicar
                </span>
              ) : null}
            </div>
            <p role="status" className="text-xs text-text-muted">
              {draftText}{' '}
              {draft && published ? `Tu equipo sigue viendo la v${published.version} hasta que publiques.` : ''}
            </p>

            <Field
              id="f-about"
              label="Quiénes somos"
              hint="Rubro y a qué se dedica la empresa."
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
              label="Glosario"
              hint="Una por línea: término = qué significa."
              error={errors['/glossary']}
            >
              {(aria) => (
                <>
                  <textarea
                    {...aria}
                    rows={8}
                    className={`${inputClass} font-mono`}
                    value={content.glossary}
                    onChange={(e) => edit({ glossary: e.target.value }, '/glossary')}
                  />
                  <Counter id="f-glossary-count" value={content.glossary} max={MAX_TEXT} />
                </>
              )}
            </Field>
            <Field
              id="f-rules"
              label="Reglas del negocio"
              hint="Una por línea. Sirven para explicar y contextualizar; no otorgan permisos."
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
            <div className="grid gap-3 md:grid-cols-[12rem_minmax(0,1fr)]">
              <Field id="f-tone" label="Tono" hint="El voseo ya viene en el núcleo.">
                {(aria) => (
                  <select
                    {...aria}
                    className={inputClass}
                    value={content.tone}
                    onChange={(e) => edit({ tone: e.target.value as VantiosTone }, '/tone')}
                  >
                    {TONES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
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
                      rows={2}
                      className={inputClass}
                      value={content.toneNote}
                      onChange={(e) => edit({ toneNote: e.target.value }, '/toneNote')}
                    />
                    <Counter id="f-tone-note-count" value={content.toneNote} max={MAX_TEXT} />
                  </>
                )}
              </Field>
            </div>

            <h3 id="ed-apps" tabIndex={-1} className="font-display text-base font-semibold text-text-main">
              Instrucciones por app
            </h3>
            <p className="-mt-2 text-xs text-text-muted">
              Cada app tiene una base del core que no se puede cambiar. El addendum es opcional y corto (hasta{' '}
              {MAX_ADDENDUM} caracteres).
            </p>
            {APP_SLUGS.map((slug) => {
              const value = content.appAddenda[slug] ?? '';
              const label = APP_LABELS[slug];
              return (
                <Field
                  key={slug}
                  id={`f-addendum-${slug}`}
                  label={`Addendum de ${label}`}
                  hint="Opcional: algo que solo valga en esta app."
                  error={errors[`/appAddenda/${slug}`]}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={3}
                        className={inputClass}
                        value={value}
                        onChange={(e) =>
                          edit({ appAddenda: { ...contentRef.current.appAddenda, [slug]: e.target.value } }, `/appAddenda/${slug}`)
                        }
                      />
                      <Counter id={`f-addendum-${slug}-count`} value={value} max={MAX_ADDENDUM} />
                    </>
                  )}
                </Field>
              );
            })}
            <Field
              id="f-note"
              label="Nota del cambio (opcional)"
              hint="Qué cambió; se ve en el historial de versiones."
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

            <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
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
          </Section>
        </div>

        <div className="space-y-6">
          <ReviewPanel review={review} hasDraft={Boolean(draft)} />
          <VersionsPanel
            versions={versions.data}
            loading={versions.isPending}
            failed={versions.isError}
            onRestore={(n) => void restore(n)}
            restoring={restoring}
          />
        </div>
      </div>

      <PlaygroundPanel
        draftLabel={draft ? `borrador v${draft.version}` : 'la versión publicada'}
        prepare={saveNow}
      />
      {dialog}
    </>
  );
}

/**
 * Setup → VantiOS → Instrucciones por cliente (artboard 06, S6): the layered prompt, the draft
 * editor with autosave, review before publishing, versions, and "Probar el borrador".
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
    <div className="space-y-6">
      <header>
        <SetupBreadcrumbs
          crumbs={[
            { label: 'Configuración', href: '/setup' },
            { label: 'Administración', href: '/setup/administracion' },
            { label: 'VantiOS', href: '/setup/administracion/vantios' },
            { label: 'Instrucciones por cliente' },
          ]}
        />
        <h1 className="font-display text-2xl font-bold text-text-main">Instrucciones por cliente</h1>
        <p className="mt-1 max-w-2xl text-sm text-text-muted">
          Cómo se arma cada respuesta de VantiOS y qué parte le toca a {tenantName}.
        </p>
      </header>
      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando instrucciones…</p>
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para editar las instrucciones de VantiOS.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{query.error.message || 'No se pudieron cargar las instrucciones.'}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <ProfileEditor profile={query.data} tenantName={tenantName} debounceMs={debounceMs} />
      )}
    </div>
  );
}
