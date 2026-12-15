'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VantiosAppModelsDto, VantiosModelsSettingsDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import { breadcrumbGroupLabel } from '@/core/setup/hierarchy';
import type { SetupItem, SetupSection } from '@/core/setup/types';
import {
  AdminApiError,
  MODELS_KEY,
  appModelsKey,
  vantiosAdmin,
  type VantiosAppSlug,
} from './adminClient';
import { ModelPicker, type CatalogState } from './ModelPicker';
import { TIERS } from './tiers';
import { Field, btnPrimary, btnPrimaryTouch, btnTouch, cardClass } from './ui';

const APP_NAMES: Record<VantiosAppSlug, string> = { arconte: 'Arconte', sellium: 'Sellium' };

type Pending = 'save' | 'restore' | null;

/**
 * «Modelo de IA» of one app (S13): the principal and savings model VantiOS uses inside that app.
 * Without a choice of its own the app uses the models of Consumo y topes (the section says which).
 * Saving and going back to Consumo y topes both ask for confirmation; the server validates the
 * models against the same catalogue as Consumo y topes. The page exists only with the grant
 * `tool.vantios-models:execute`; a 403 of the API (the grant was taken away) draws nothing but a note.
 */
function AppModelsCard({ app, current }: { app: VantiosAppSlug; current: VantiosAppModelsDto }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const name = APP_NAMES[app];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<VantiosModelsSettingsDto>({
    standardModel: current.standardModel,
    lightModel: current.lightModel,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);

  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const catalogState: CatalogState = models.isPending
    ? { status: 'pending' }
    : models.isError
      ? { status: 'error', retry: () => void models.refetch() }
      : { status: 'ready', catalog: models.data };
  const label = (id: string) => models.data?.models.find((m) => m.id === id)?.name ?? id;

  const showPickers = current.custom || editing;
  const dirty = draft.standardModel !== current.standardModel || draft.lightModel !== current.lightModel;
  const canSave = showPickers && (dirty || (editing && !current.custom));

  const update = (patch: Partial<VantiosModelsSettingsDto>) => {
    setDraft((d) => ({ ...d, ...patch }));
    const touched = Object.keys(patch).map((field) => `/${field}`);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([pointer]) => !touched.includes(pointer))));
  };
  const resetDraft = () => {
    setDraft({ standardModel: current.standardModel, lightModel: current.lightModel });
    setErrors({});
  };
  const finish = (result: VantiosAppModelsDto) => {
    queryClient.setQueryData(appModelsKey(app), result);
    setDraft({ standardModel: result.standardModel, lightModel: result.lightModel });
    setEditing(false);
    setErrors({});
  };
  const run = async (kind: 'save' | 'restore') => {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === 'save') {
        finish(await vantiosAdmin.putAppModels(app, draft));
        toast({ title: `Modelo de IA de ${name} guardado`, type: 'success' });
      } else {
        finish(await vantiosAdmin.deleteAppModels(app));
        toast({ title: `${name} vuelve a usar el modelo de Consumo y topes`, type: 'success' });
      }
    } catch (err) {
      if (kind === 'save' && err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: kind === 'save' ? 'No se pudo guardar. Tus cambios siguen acá.' : 'No se pudo restaurar.',
          description: err instanceof Error ? err.message : undefined,
          type: 'error',
        });
      }
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const helper: Record<string, string> = {
    standardModel: `Responde los pedidos que se hacen desde ${name}.`,
    lightModel: `Solo responde en ${name} cuando se llega al presupuesto y la política de Consumo y topes es degradar al modelo ligero.`,
  };

  return (
    <section id="modelo-ia" aria-labelledby="h-modelo-ia" className={`${cardClass} max-w-3xl`}>
      <header className="mb-3">
        <h2 id="h-modelo-ia" className="font-display text-lg font-semibold text-text-main">
          Modelo de IA
        </h2>
        <p className="mt-0.5 text-xs text-text-muted">
          Con qué modelo responde VantiOS cuando alguien lo usa en {name}. Las demás apps no cambian.
        </p>
      </header>

      {!showPickers ? (
        <div className="space-y-3">
          <p className="text-sm text-text-main" data-testid="app-models-inherited">
            Usa el de VantiOS (Consumo y topes): <b>{label(current.tenantStandardModel)}</b>
            <span className="text-text-muted"> · de ahorro: {label(current.tenantLightModel)}</span>
          </p>
          <button type="button" className={btnTouch} onClick={() => setEditing(true)}>
            Elegir un modelo para {name}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {current.custom ? (
            <p className="text-xs text-text-muted">
              {name} tiene su propia elección. Consumo y topes usa {label(current.tenantStandardModel)} y{' '}
              {label(current.tenantLightModel)}.
            </p>
          ) : (
            <p className="text-xs text-text-muted">
              Partís del modelo de Consumo y topes. Nada cambia hasta que guardes.
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {TIERS.map((tier) => (
              <Field
                key={tier.key}
                id={`app-model-${tier.key}`}
                label={tier.name}
                hint={helper[tier.field]}
                error={errors[`/${tier.field}`]}
              >
                {(aria) => (
                  <div role="group" aria-label={tier.name}>
                    <ModelPicker
                      id={aria.id}
                      aria={aria}
                      value={draft[tier.field]}
                      onChange={(v) => update({ [tier.field]: v })}
                      state={catalogState}
                    />
                  </div>
                )}
              </Field>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3">
            {canSave ? (
              <>
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-warning" />
                <p className="flex-1 text-sm font-medium text-text-main">Cambios sin guardar</p>
              </>
            ) : (
              <span className="flex-1" />
            )}
            {current.custom ? (
              <button type="button" className={btnTouch} onClick={() => setPending('restore')} disabled={busy}>
                Volver al de Consumo y topes
              </button>
            ) : (
              <button
                type="button"
                className={btnTouch}
                onClick={() => {
                  setEditing(false);
                  resetDraft();
                }}
              >
                Cancelar
              </button>
            )}
            {canSave && current.custom ? (
              <button
                type="button"
                className={btnTouch}
                onClick={resetDraft}
                disabled={busy}
              >
                Descartar
              </button>
            ) : null}
            <button
              type="button"
              className={btnPrimaryTouch}
              onClick={() => setPending('save')}
              disabled={!canSave || busy}
              aria-busy={busy}
            >
              {busy && pending === 'save' ? 'Guardando…' : 'Guardar modelo'}
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pending === 'save'}
        onClose={() => setPending(null)}
        onCancel={() => setPending(null)}
        onConfirm={() => void run('save')}
        title={`Guardar el modelo de ${name}`}
        description={`VantiOS usará estos modelos solo en ${name}`}
        message={`${name} usará ${label(draft.standardModel)} como principal y ${label(draft.lightModel)} como modelo de ahorro. Vale desde la próxima consulta.`}
        confirmLabel="Guardar"
        cancelLabel="Cancelar"
      />
      <ConfirmDialog
        open={pending === 'restore'}
        onClose={() => setPending(null)}
        onCancel={() => setPending(null)}
        onConfirm={() => void run('restore')}
        title="Volver al modelo de Consumo y topes"
        description={`${name} deja de tener un modelo propio`}
        message={`Se borra la elección de ${name}: VantiOS usará ${label(current.tenantStandardModel)} y ${label(current.tenantLightModel)}, los de Consumo y topes.`}
        confirmLabel="Volver"
        cancelLabel="Cancelar"
        destructive
      />
    </section>
  );
}

/** The data of the section; draws nothing when the account lacks the grant (403). */
export function VantiosAppModelsSection({ app }: { app: VantiosAppSlug }) {
  const query = useQuery({ queryKey: appModelsKey(app), queryFn: () => vantiosAdmin.getAppModels(app), retry: false });
  if (query.error instanceof AdminApiError && query.error.status === 403) return null;
  if (query.isPending) {
    return (
      <section id="modelo-ia" className={`${cardClass} max-w-3xl`} aria-label="Modelo de IA">
        <p role="status" className="text-sm text-text-muted">
          Cargando el modelo de IA…
        </p>
      </section>
    );
  }
  if (query.isError) {
    return (
      <section id="modelo-ia" className={`${cardClass} max-w-3xl`} aria-label="Modelo de IA">
        <div role="alert" className="text-sm text-status-danger">
          <p>{query.error.message || 'No se pudo cargar el modelo de IA.'}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      </section>
    );
  }
  // Remounted when the saved state changes so the draft always starts from what the server holds.
  return <AppModelsCard key={`${query.data.custom}-${query.data.standardModel}-${query.data.lightModel}`} app={app} current={query.data} />;
}

/** Setup → Arconte / Sellium → Modelo de IA (S13). */
export function VantiosAppModelsPage({
  app,
  section,
  item,
}: {
  app: VantiosAppSlug;
  section: SetupSection;
  item: SetupItem;
}) {
  const groupLabel = breadcrumbGroupLabel(section, item.ID);
  return (
    <div className="space-y-6">
      <header>
        <SetupBreadcrumbs
          crumbs={[
            { label: 'Configuración', href: '/setup' },
            { label: section.LABEL, href: `/setup/${section.ID}` },
            ...(groupLabel ? [{ label: groupLabel }] : []),
            { label: item.LABEL },
          ]}
        />
        <h1 className="font-display text-2xl font-bold text-text-main">{item.LABEL}</h1>
        <p className="mt-1 max-w-2xl text-sm text-text-muted">{item.DESCRIPTION}</p>
      </header>
      <VantiosAppModelsSection app={app} />
    </div>
  );
}
