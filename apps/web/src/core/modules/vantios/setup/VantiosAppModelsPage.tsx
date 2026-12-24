'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import type { VantiosAppModelsDto, VantiosModelsSettingsDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { SaveBar, SetupPageHeader, SetupRadio, SetupSection } from '@/core/setup/components/ui';
import type { SetupItem, SetupSection as SetupSectionDef } from '@/core/setup/types';
import {
  AdminApiError,
  MODELS_KEY,
  USAGE_KEY,
  appModelsKey,
  vantiosAdmin,
  type VantiosAppSlug,
} from './adminClient';
import { AI_APP_PAGES, aiUsage, aiUsageKey, costText, unknownUses } from './aiUsage';
import { ModelPicker, type CatalogState } from './ModelPicker';
import { formatUsd } from './money';
import { microToCents, monthName } from './usageMath';
import { Field, btnPrimary, btn, cardClass } from './ui';

const APP_NAMES: Record<VantiosAppSlug, string> = { arconte: 'Arconte', sellium: 'Sellium' };

const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const usd = (micro: number) => formatUsd(microToCents(micro));

const PICKERS = [
  { key: 'standard', field: 'standardModel', label: 'Para responder', hint: 'El que se usa mientras no se llega al tope.' },
  { key: 'light', field: 'lightModel', label: 'Al llegar al tope', hint: 'Más barato, para no dejar de responder.' },
] as const;

type Pending = 'save' | 'restore' | null;

/**
 * «Modelo de IA» of one app (S13): the two models VantiOS uses inside that app.
 * Without a choice of its own the app uses the general models (the section says which).
 * Saving and going back to the general ones both ask for confirmation; the server validates the
 * models against the same catalogue as the general ones. The page exists only with the grant
 * `tool.vantios-models:execute`; a 403 of the API (the grant was taken away) draws nothing but a note.
 */
function AppModelsCard({ app, current }: { app: VantiosAppSlug; current: VantiosAppModelsDto }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const name = APP_NAMES[app];
  const [own, setOwn] = useState(current.custom);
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

  // Another choice than the saved one, or other models of its own.
  const dirty =
    own !== current.custom ||
    (own && (draft.standardModel !== current.standardModel || draft.lightModel !== current.lightModel));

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
    void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
    setDraft({ standardModel: result.standardModel, lightModel: result.lightModel });
    setOwn(result.custom);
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
        toast({ title: `${name} vuelve a usar el modelo general`, type: 'success' });
      }
    } catch (err) {
      if (kind === 'save' && err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: kind === 'save' ? 'No se pudo guardar. Tus cambios siguen acá.' : 'No se pudo restaurar.',
          description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
          type: 'error',
        });
      }
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const choose = (next: boolean) => {
    setOwn(next);
    resetDraft();
  };

  return (
    <>
      <SetupSection
        id="modelo-ia"
        layout="split"
        title="Modelo"
        hint="Vale para todas las personas que usan esta app."
      >
        <div role="radiogroup" aria-labelledby="h-modelo-ia">
          <SetupRadio
            name={`modelo-${app}`}
            value="general"
            checked={!own}
            onChange={() => choose(false)}
            label="El general"
            hint={
              <span data-testid="app-models-inherited">
                {label(current.tenantStandardModel)}, y {label(current.tenantLightModel)} al llegar al tope
              </span>
            }
          />
          <SetupRadio
            name={`modelo-${app}`}
            value="own"
            checked={own}
            onChange={() => choose(true)}
            label={`Uno propio para ${name}`}
            hint="Las demás apps no cambian"
          />
        </div>
        {own ? (
          <div className="grid gap-4 border-t border-border-subtle pt-4 md:grid-cols-2">
            {PICKERS.map((tier) => (
              <Field
                key={tier.field}
                id={`app-model-${tier.key}`}
                label={tier.label}
                hint={tier.hint}
                error={errors[`/${tier.field}`]}
              >
                {(aria) => (
                  <ModelPicker
                    id={aria.id}
                    aria={aria}
                    value={draft[tier.field]}
                    onChange={(v) => update({ [tier.field]: v })}
                    state={catalogState}
                  />
                )}
              </Field>
            ))}
          </div>
        ) : null}
      </SetupSection>

      <AppSpendSection app={app} />

      <SaveBar
        dirty={dirty}
        saving={busy}
        onDiscard={() => choose(current.custom)}
        onSave={() => setPending(own ? 'save' : 'restore')}
      />

      <ConfirmDialog
        open={pending === 'save'}
        onClose={() => setPending(null)}
        onCancel={() => setPending(null)}
        onConfirm={() => void run('save')}
        title={`Guardar el modelo de ${name}`}
        description={`VantiOS usará estos modelos solo en ${name}`}
        message={`${name} usará ${label(draft.standardModel)} para responder y ${label(draft.lightModel)} al llegar al tope. Vale desde la próxima consulta.`}
        confirmLabel="Guardar"
        cancelLabel="Cancelar"
      />
      <ConfirmDialog
        open={pending === 'restore'}
        onClose={() => setPending(null)}
        onCancel={() => setPending(null)}
        onConfirm={() => void run('restore')}
        title="Volver al modelo general"
        description={`${name} deja de tener un modelo propio`}
        message={`Se borra la elección de ${name}: VantiOS usará ${label(current.tenantStandardModel)} y ${label(current.tenantLightModel)}, los generales.`}
        confirmLabel="Volver"
        cancelLabel="Cancelar"
        destructive
      />
    </>
  );
}

/** What the app spent this month; draws nothing for an account that may not read the usage. */
function AppSpendSection({ app }: { app: VantiosAppSlug }) {
  const name = APP_NAMES[app];
  const query = useQuery({ queryKey: aiUsageKey(app), queryFn: () => aiUsage.get(app), retry: false });
  // 404: the company has no licence that spends in this app.
  if (query.error instanceof AdminApiError && [403, 404].includes(query.error.status)) return null;
  const data = query.data;
  return (
    <SetupSection
      id="gasto-app"
      layout="split"
      title={`Gasto de ${name}`}
      hint={data ? `En ${monthName(data.monthStart)}, del total de ${usd(data.companyCostMicroUsd)}.` : undefined}
    >
      {query.isPending ? (
        <p role="status" className="text-sm text-text-muted">
          Cargando el gasto…
        </p>
      ) : query.isError ? (
        <div role="alert" className="text-sm text-status-danger">
          <p>{`No se pudo cargar el gasto de ${name}.`}</p>
          <button type="button" className={`${btn} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <>
          {data && data.uses > 0 ? (
            <BarList
              layout="above"
              label={`Gasto del mes de ${name}`}
              max={data.companyCostMicroUsd}
              bars={[
                {
                  key: app,
                  label: name,
                  value: data.costMicroUsd,
                  detail: `${nf0.format(data.uses)} usos`,
                  amount: costText(data),
                  note: data.unknownCostUses > 0 ? unknownUses(data.unknownCostUses) : undefined,
                },
              ]}
            />
          ) : (
            <p className="text-sm text-text-muted">{name} todavía no tiene consumo este mes.</p>
          )}
          <Link className={btn} href={AI_APP_PAGES[app]}>
            Ver consumo
          </Link>
        </>
      )}
    </SetupSection>
  );
}

/** The data of the section; draws nothing when the account lacks the grant (403). */
export function VantiosAppModelsSection({ app }: { app: VantiosAppSlug }) {
  const query = useQuery({ queryKey: appModelsKey(app), queryFn: () => vantiosAdmin.getAppModels(app), retry: false });
  if (query.error instanceof AdminApiError && query.error.status === 403) return null;
  if (query.isPending) {
    return (
      <section id="modelo-ia" data-setup-box="" className={cardClass} aria-label="Modelo de IA">
        <p role="status" className="text-sm text-text-muted">
          Cargando el modelo de IA…
        </p>
      </section>
    );
  }
  if (query.isError) {
    return (
      <section id="modelo-ia" data-setup-box="" className={cardClass} aria-label="Modelo de IA">
        <div role="alert" className="text-sm text-status-danger">
          <p>{userMessage(query.error, 'No se pudo cargar el modelo de IA.')}</p>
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
  section: SetupSectionDef;
  item: SetupItem;
}) {
  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: section.LABEL },
          { label: item.LABEL },
        ]}
        title={`${item.LABEL} de ${APP_NAMES[app]}`}
        description={`Con qué responde VantiOS cuando lo usan en ${APP_NAMES[app]}.`}
      />
      <VantiosAppModelsSection app={app} />
    </div>
  );
}
