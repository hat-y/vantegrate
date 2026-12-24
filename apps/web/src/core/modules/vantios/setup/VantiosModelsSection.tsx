'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VantiosModelsSettingsDto, VantiosSettingsDto, VantiosUsageDto } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { SaveBar, SetupSection } from '@/core/setup/components/ui';
import {
  AdminApiError,
  MODELS_KEY,
  MODELS_SETTINGS_KEY,
  SETTINGS_KEY,
  USAGE_KEY,
  vantiosAdmin,
} from './adminClient';
import { aiUsage, aiUsageKey } from './aiUsage';
import { formatUsd } from './money';
import { ModelPicker, modelOption, type CatalogState } from './ModelPicker';
import {
  costMicro,
  MICRO_PER_CENT,
  microToCents,
  modelUsage,
  projectedMonthMicro,
  scaleToMonth,
} from './usageMath';
import { Field, btnPrimary, cardClass, inputClass } from './ui';

const PICKERS = [
  { key: 'standard', field: 'standardModel', label: 'Para responder', hint: 'El que se usa mientras no se llega al tope.' },
  {
    key: 'light',
    field: 'lightModel',
    label: 'Al llegar al tope',
    hint: 'Más barato, para no dejar de responder. Solo se usa cuando se llega al tope y en «Al llegar al tope» está elegido «Seguir con un modelo más económico»; con «Pausar VantiOS» no responde nadie.',
  },
] as const;

/**
 * The state of the general model: the saved models, the draft being edited and the save, which
 * goes to `PUT /admin/vantios/models-settings` (grant `tool.vantios-models:execute`, S26) and never
 * touches the rest of the settings.
 */
function useModelsEditor(initial: VantiosModelsSettingsDto) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const dirty = draft.standardModel !== saved.standardModel || draft.lightModel !== saved.lightModel;

  const update = (patch: Partial<VantiosModelsSettingsDto>) => {
    setDraft((d) => ({ ...d, ...patch }));
    const touched = Object.keys(patch).map((field) => `/${field}`);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([pointer]) => !touched.includes(pointer))));
  };
  const discard = () => {
    setDraft(saved);
    setErrors({});
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setErrors({});
    try {
      const result = await vantiosAdmin.putModelsSettings(draft);
      setSaved(result);
      setDraft(result);
      queryClient.setQueryData(MODELS_SETTINGS_KEY, result);
      // The settings PUT carries the models too: a cached copy would bring the old ones back.
      queryClient.setQueryData<VantiosSettingsDto>(SETTINGS_KEY, (s) => (s ? { ...s, ...result } : s));
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      void queryClient.invalidateQueries({ queryKey: ['vantios', 'app-models'] });
      toast({ title: 'Modelos de VantiOS guardados', type: 'success' });
    } catch (err) {
      if (err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: 'No se pudo guardar. Tus cambios siguen acá.',
          description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
          type: 'error',
        });
      }
    } finally {
      setSaving(false);
    }
  };
  return { saved, draft, errors, saving, dirty, update, discard, save };
}

/**
 * What this month's use of the saved model would cost with another catalogue model, projected to the
 * end of the month. A small, collapsed option: choosing a model never depends on it.
 */
function CostComparison({ principal, usage }: { principal: string; usage: VantiosUsageDto | undefined }) {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState('');
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  // The general cap, to say whether the month would pass it; without one there is nothing to pass.
  const spend = useQuery({ queryKey: aiUsageKey(), queryFn: () => aiUsage.get(), retry: false, enabled: open });
  const cap = spend.data?.generalCap;
  const catalog = models.data?.models ?? [];
  const candidate = catalog.find((m) => m.id === other);

  let result: string | null = null;
  let overBudget = false;
  if (candidate && usage) {
    const spent = usage.monthToDateMicroUsd;
    const base = modelUsage(usage, principal);
    if (spent <= 0 || !base) {
      result = 'Todavía no hay consumo este mes para estimarlo.';
    } else {
      const projected = projectedMonthMicro(usage);
      const baseMonth = scaleToMonth(base.costMicroUsd, spent, projected);
      const month = scaleToMonth(
        costMicro(base.tokensIn, base.tokensOut, candidate.inputMicroUsdPerMtok, candidate.outputMicroUsdPerMtok),
        spent,
        projected,
      );
      const delta = month - baseMonth;
      overBudget = delta > 0 && !!cap && projected + delta > cap.capCents * MICRO_PER_CENT;
      const change =
        Math.abs(delta) < MICRO_PER_CENT / 2
          ? 'sin diferencia'
          : `${delta > 0 ? '+' : '−'}${formatUsd(microToCents(Math.abs(delta)))} por mes`;
      result = `Con ${candidate.name}, lo que este mes hizo el modelo para responder costaría ${formatUsd(microToCents(month))} al mes (${change}); hoy ${formatUsd(microToCents(baseMonth))}.`;
    }
  }

  return (
    <div className="border-t border-border-subtle pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="modelos-comparar"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6"
      >
        Comparar el costo con otro modelo
      </button>
      {open ? (
        <div id="modelos-comparar" className="mt-3 max-w-md space-y-2">
          <Field id="compare-other" label="Modelo a comparar" hint="Estima el mes con lo que ya se usó. No cambia nada.">
            {(aria) => (
              <select {...aria} className={inputClass} value={other} onChange={(e) => setOther(e.target.value)} disabled={catalog.length === 0}>
                <option value="">Elegir un modelo…</option>
                {catalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelOption(m)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div role="status" aria-live="polite">
            {result ? <p className="text-sm text-text-main">{result}</p> : null}
            {overBudget ? (
              <p className="mt-1 text-sm font-semibold text-status-danger">Con este modelo el mes superaría el tope.</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ModelsForm({ initial, usage }: { initial: VantiosModelsSettingsDto; usage: VantiosUsageDto | undefined }) {
  const editor = useModelsEditor(initial);
  const { draft, saved, errors, update } = editor;
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const state: CatalogState = models.isPending
    ? { status: 'pending' }
    : models.isError
      ? { status: 'error', retry: () => void models.refetch() }
      : { status: 'ready', catalog: models.data };

  return (
    <>
      <SetupSection id="modelos" layout="split" title="Modelo" hint="Junto a cada nombre, el precio por millón de lo que lee y de lo que responde.">
        <div className="grid gap-4 md:grid-cols-2">
          {PICKERS.map((tier) => (
            <Field key={tier.key} id={`model-${tier.key}`} label={tier.label} hint={tier.hint} error={errors[`/${tier.field}`]}>
              {(aria) => (
                <ModelPicker
                  id={aria.id}
                  aria={aria}
                  value={draft[tier.field]}
                  onChange={(v) => update({ [tier.field]: v })}
                  state={state}
                />
              )}
            </Field>
          ))}
        </div>
        <CostComparison principal={saved.standardModel} usage={usage} />
      </SetupSection>
      <SaveBar dirty={editor.dirty} saving={editor.saving} onDiscard={editor.discard} onSave={() => void editor.save()} />
    </>
  );
}

/**
 * The general model of VantiOS (S7, S26). Only for whoever holds the grant
 * `tool.vantios-models:execute`: a 403 of the models endpoint draws a note instead of the form.
 */
export function VantiosModelsSection({ usage }: { usage: VantiosUsageDto | undefined }) {
  const query = useQuery({ queryKey: MODELS_SETTINGS_KEY, queryFn: vantiosAdmin.getModelsSettings, retry: false });
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
  if (forbidden) {
    return (
      <p role="alert" data-setup-box="" className={`text-sm text-text-main ${cardClass}`}>
        No tenés permiso para cambiar el modelo de IA.
      </p>
    );
  }
  if (query.isPending) {
    return (
      <section data-setup-box="" className={`min-h-64 ${cardClass}`} aria-label="Modelo">
        <p role="status" className="text-sm text-text-muted">
          Cargando el modelo de IA…
        </p>
      </section>
    );
  }
  if (query.isError) {
    return (
      <section data-setup-box="" className={cardClass} aria-label="Modelo">
        <div role="alert" className="text-sm text-status-danger">
          <p>{userMessage(query.error, 'No se pudieron cargar los modelos.')}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      </section>
    );
  }
  return <ModelsForm initial={query.data} usage={usage} />;
}
