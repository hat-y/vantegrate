'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosProfileDto } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { SetupColumns, SetupPageHeader, SetupTabs } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { AdminApiError, PROFILE_KEY, vantiosAdmin } from './adminClient';
import { DiffView } from './DiffView';
import { BusinessBlock, MAX_ADDENDUM, MAX_TEXT, RulesBlock, ToneBlock } from './InstructionsBlocks';
import { CommonLayers, ReviewPanel } from './InstructionsLayers';
import { VersionsMenu, dateTime, shortDate } from './InstructionsVersions';
import { useLicensedApps } from './licensedApps';
import { APP_LABELS } from './lineDiff';
import { PromptAssemblyPanel, formatTokens as n } from './PromptAssemblyPanel';
import { StatusPill } from './tabs';
import { Field, btnPrimary, btn, inputClass } from './ui';
import { useProfileDraft } from './useProfileDraft';

const MAX_TOTAL = 8000;

function PageHeader({ tenantName, actions }: { tenantName: string; actions?: React.ReactNode }) {
  return (
    <SetupPageHeader
      crumbs={[
        { label: 'Configuración', href: '/setup' },
        { label: 'VantiOS' },
        { label: 'Instrucciones' },
      ]}
      title="Instrucciones"
      description={`Lo que VantiOS sabe de ${tenantName}.`}
      actions={actions}
    />
  );
}

type EditorTab = 'negocio' | 'reglas' | 'tono';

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
  const {
    published,
    draft,
    content,
    errors,
    saveState,
    review,
    reviewFailed,
    refreshReview,
    draftDiff,
    publishing,
    restoring,
    versions,
    edit,
    publish,
    restore,
    showDraftDiff,
    dialog,
  } = useProfileDraft(profile, tenantName, debounceMs);
  const licensedApps = useLicensedApps();
  const [editorTab, setEditorTab] = useState<EditorTab>('negocio');
  const [scope, setScope] = useState('generales');

  const appsWithAddendum: string[] = licensedApps.apps;
  const totalChars =
    content.about.length +
    content.glossary.length +
    content.businessRules.length +
    content.toneNote.length +
    Object.values(content.appAddenda).reduce((sum, text) => sum + text.length, 0);
  const overTotal = totalChars > MAX_TOTAL;

  const tabLabel = (label: string, over: boolean, ...pointers: string[]) =>
    over || errorsIn(errors, ...pointers) ? `${label} · Se pasa` : label;
  const aboutOver = content.about.length > MAX_TEXT || content.glossary.length > MAX_TEXT;
  const rulesOver =
    content.businessRules.length > MAX_TEXT || Object.values(content.appAddenda).some((t) => t.length > MAX_ADDENDUM);
  const toneOver = content.toneNote.length > MAX_TEXT;

  const scopeOptions: { id: string; label: string }[] = [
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
        <span className="max-w-[56ch] text-sm text-text-muted">
          {draft.createdByName ? `Lo está editando ${draft.createdByName}` : 'Último cambio'} · {dateTime(draft.createdAt)}
        </span>
      ) : null}
      <span className="max-w-[56ch] text-sm text-text-muted">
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
        data-setup-box=""
        className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
      >
        {statusMeta}
      </div>

      <SetupColumns
        aside={
          <section
            aria-label="Cómo se arma el prompt"
            data-setup-box=""
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface"
          >
            <PromptAssemblyPanel
              coreLayers={profile.coreLayers ?? []}
              nucleoVersion={profile.nucleoVersion}
              content={content}
              profileSource={draft ? 'draft' : published ? 'published' : 'none'}
            />
          </section>
        }
      >
        <div className="space-y-5 [&_p]:max-w-[56ch]">
          <section aria-label="Editor del borrador" data-setup-box="" className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
            <div className="px-2">
              <SetupTabs<EditorTab>
                label="Bloques del perfil"
                prefix="ed"
                value={editorTab}
                onChange={setEditorTab}
                tabs={[
                  { id: 'negocio', label: tabLabel('Negocio', aboutOver, '/about', '/glossary') },
                  { id: 'reglas', label: tabLabel('Reglas', rulesOver, '/businessRules', '/appAddenda') },
                  { id: 'tono', label: tabLabel('Tono', toneOver, '/tone', '/toneNote') },
                ]}
              />
            </div>

            {editorTab === 'negocio' ? <BusinessBlock content={content} errors={errors} edit={edit} /> : null}
            {editorTab === 'reglas' ? (
              <RulesBlock
                content={content}
                errors={errors}
                edit={edit}
                scope={activeScope}
                scopeOptions={scopeOptions}
                onScope={setScope}
              />
            ) : null}
            {editorTab === 'tono' ? <ToneBlock content={content} errors={errors} edit={edit} /> : null}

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
      </SetupColumns>
      {dialog}
    </>
  );
}

/**
 * Setup → VantiOS → Instrucciones (artboard 02, S23): the draft editor in three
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
            <p className="min-h-dvh text-sm text-text-muted">Cargando instrucciones…</p>
          ) : forbidden ? (
            <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
              No tenés permiso para editar las instrucciones de VantiOS.
            </p>
          ) : (
            <div
              role="alert"
              data-setup-box=""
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
