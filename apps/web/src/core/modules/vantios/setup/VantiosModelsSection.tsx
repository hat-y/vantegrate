'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VantiosModelsSettingsDto } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { AdminApiError, MODELS_KEY, MODELS_SETTINGS_KEY, USAGE_KEY, vantiosAdmin } from './adminClient';
import { formatUsd } from './money';
import { ModelPicker, type CatalogState } from './ModelPicker';
import { TIERS } from './tiers';
import {
  costMicro,
  MICRO_PER_CENT,
  microToCents,
  modelUsage,
  projectedMonthMicro,
  scaleToMonth,
} from './usageMath';
import { Field, btnPrimary, btn, cardClass, inputClass } from './ui';

/**
 * The state of the Modelos section: the saved models, the draft being edited and the save, which
 * goes to `PUT /admin/vantios/models-settings` (grant `tool.vantios-models:execute`, S26) and never
 * touches the rest of the settings.
 */
function useModelsEditor(initial: VantiosModelsSettingsDto, onSaved: (saved: VantiosModelsSettingsDto) => void) {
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
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      onSaved(result);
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
 * What this month's tokens of the saved principal model would cost with another catalogue model,
 * projected to the end of the month. A small, collapsed option: choosing a model never depends on it.
 */
function CostComparison({ principal, budgetCents }: { principal: string; budgetCents: number }) {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState('');
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const usage = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  const catalog = models.data?.models ?? [];
  const candidate = catalog.find((m) => m.id === other);

  let result: string | null = null;
  let overBudget = false;
  if (candidate && usage.data) {
    const spent = usage.data.monthToDateMicroUsd;
    const base = modelUsage(usage.data, principal);
    if (spent <= 0 || !base) {
      result = 'Todavía no hay consumo este mes para estimarlo.';
    } else {
      const projected = projectedMonthMicro(usage.data);
      const baseMonth = scaleToMonth(base.costMicroUsd, spent, projected);
      const month = scaleToMonth(
        costMicro(base.tokensIn, base.tokensOut, candidate.inputMicroUsdPerMtok, candidate.outputMicroUsdPerMtok),
        spent,
        projected,
      );
      const delta = month - baseMonth;
      overBudget = delta > 0 && projected + delta > budgetCents * MICRO_PER_CENT;
      const change =
        Math.abs(delta) < MICRO_PER_CENT / 2
          ? 'sin diferencia'
          : `${delta > 0 ? '+' : '−'}${formatUsd(microToCents(Math.abs(delta)))} por mes`;
      result = `Con ${candidate.name} los tokens de este mes del modelo principal costarían ${formatUsd(microToCents(month))} al mes (${change}); hoy ${formatUsd(microToCents(baseMonth))}.`;
    }
  }

  return (
    <div className="border-t border-border-subtle pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="modelos-comparar"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        Comparar el costo con otro modelo
      </button>
      {open ? (
        <div id="modelos-comparar" className="mt-3 max-w-md space-y-2">
          <Field id="compare-other" label="Modelo a comparar" hint="Estima el mes con los tokens que ya usó el modelo principal. No cambia nada.">
            {(aria) => (
              <select {...aria} className={inputClass} value={other} onChange={(e) => setOther(e.target.value)} disabled={catalog.length === 0}>
                <option value="">Elegir un modelo…</option>
                {catalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.id}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div role="status" aria-live="polite">
            {result ? <p className="text-xs text-text-main">{result}</p> : null}
            {overBudget ? (
              <p className="mt-1 text-xs font-semibold text-status-danger">Con este modelo el mes superaría el presupuesto.</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ModelsCard({
  initial,
  budgetCents,
  onSaved,
}: {
  initial: VantiosModelsSettingsDto;
  budgetCents: number;
  onSaved: (saved: VantiosModelsSettingsDto) => void;
}) {
  const editor = useModelsEditor(initial, onSaved);
  const { draft, saved, errors, update } = editor;
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const state: CatalogState = models.isPending
    ? { status: 'pending' }
    : models.isError
      ? { status: 'error', retry: () => void models.refetch() }
      : { status: 'ready', catalog: models.data };

  const helper: Record<string, string> = {
    standardModel: 'Responde todos los pedidos: consultas con herramientas, resúmenes de documentos y listados.',
    lightModel:
      'Solo se usa cuando se llega al presupuesto y la política «Al llegar al presupuesto» está en «Degradar al modelo ligero». Con «Pausar VantiOS» no responde nadie.',
  };

  return (
    <section
      id="modelos"
      aria-labelledby="h-modelos"
      className={`${cardClass} scroll-mt-4`}
      // This card sits inside the settings form: Enter in a search box must not save the budget.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
      }}
    >
      <header className="mb-3">
        <h2 id="h-modelos" className="font-display text-xl font-semibold text-text-main">
          Modelos
        </h2>
        <p className="mt-1 max-w-[65ch] text-sm text-text-muted">
          Con qué modelo responde VantiOS. Se guardan aparte del presupuesto, con su propio botón.
        </p>
      </header>
      <div className="grid gap-4 md:grid-cols-2">
        {TIERS.map((tier) => (
          <Field key={tier.key} id={`model-${tier.key}`} label={tier.name} hint={helper[tier.field]} error={errors[`/${tier.field}`]}>
            {(aria) => (
              <div role="group" aria-label={tier.name}>
                <ModelPicker
                  id={aria.id}
                  aria={aria}
                  value={draft[tier.field]}
                  onChange={(v) => update({ [tier.field]: v })}
                  state={state}
                />
              </div>
            )}
          </Field>
        ))}
      </div>
      {editor.dirty ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-warning" />
          <p className="flex-1 text-sm font-medium text-text-main">Cambios sin guardar</p>
          <button type="button" className={btn} onClick={editor.discard} disabled={editor.saving}>
            Descartar
          </button>
          <button type="button" className={btnPrimary} onClick={() => void editor.save()} disabled={editor.saving} aria-busy={editor.saving}>
            {editor.saving ? 'Guardando…' : 'Guardar modelos'}
          </button>
        </div>
      ) : null}
      <div className="mt-4">
        <CostComparison principal={saved.standardModel} budgetCents={budgetCents} />
      </div>
    </section>
  );
}

/**
 * Setup → VantiOS → Consumo y topes → Modelos (S7, S20-S21, S26): the principal and the savings
 * model of VantiOS, next to the budget policy that decides when the savings one answers. Only for
 * whoever holds the grant `tool.vantios-models:execute`: without it (a 403 of the models
 * endpoint) the section is not drawn at all.
 */
export function VantiosModelsSection({
  budgetCents,
  onSaved,
}: {
  budgetCents: number;
  onSaved: (saved: VantiosModelsSettingsDto) => void;
}) {
  const query = useQuery({ queryKey: MODELS_SETTINGS_KEY, queryFn: vantiosAdmin.getModelsSettings, retry: false });
  if (query.error instanceof AdminApiError && query.error.status === 403) return null;
  if (query.isPending) {
    return (
      <section id="modelos" className={cardClass} aria-label="Modelos">
        <p className="text-sm text-text-muted">Cargando los modelos de VantiOS…</p>
      </section>
    );
  }
  if (query.isError) {
    return (
      <section id="modelos" className={cardClass} aria-label="Modelos">
        <div role="alert" className="text-sm text-status-danger">
          <p>{userMessage(query.error, 'No se pudieron cargar los modelos.')}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      </section>
    );
  }
  return <ModelsCard initial={query.data} budgetCents={budgetCents} onSaved={onSaved} />;
}
