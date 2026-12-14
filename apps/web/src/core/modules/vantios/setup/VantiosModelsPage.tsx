'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VantiosModelCatalogDto,
  VantiosModelDto,
  VantiosModelsSettingsDto,
  VantiosUsageDto,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import {
  AdminApiError,
  MODELS_KEY,
  MODELS_SETTINGS_KEY,
  USAGE_KEY,
  vantiosAdmin,
} from './adminClient';
import { formatUsd } from './money';
import { ModelPicker } from './ModelPicker';
import { EditorForm, SettingsPageFrame } from './settingsEditor';
import { TIERS, tiersUsing, type Tier } from './tiers';
import { costMicro, microToCents, modelUsage, projectedMonthMicro, scaleToMonth, MICRO_PER_CENT } from './usageMath';
import { Field, btnPrimary, btnPrimaryTouch, btnTouch, inputTouch } from './ui';

/** Candidates compared side by side for one level. */
const CANDIDATES = 3;
const pillTone = {
  info: 'bg-status-info-soft text-status-info',
  ok: 'bg-status-success-soft text-status-success',
  warn: 'bg-status-warning-soft text-status-warning',
  bad: 'bg-status-danger-soft text-status-danger',
  neutral: 'border border-border-subtle bg-surface-alt text-text-muted',
} as const;

function Pill({ tone, children }: { tone: keyof typeof pillTone; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${pillTone[tone]}`}
    >
      {children}
    </span>
  );
}

const millions = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const thousands = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
/** `1.048.576` → `1 M tokens`; `400.000` → `400 mil tokens`. */
export function contextText(length: number | null | undefined): string {
  if (length == null) return 'No informado';
  return length >= 1_000_000
    ? `${millions.format(length / 1_000_000)} M tokens`
    : `${thousands.format(Math.round(length / 1000))} mil tokens`;
}

/** Minutes since the catalogue was fetched, in words. */
function ageText(fetchedAt: string): string {
  const minutes = Math.round((Date.now() - Date.parse(fetchedAt)) / 60_000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return 'actualizado recién';
  if (minutes < 60) return `actualizado hace ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}`;
  const hours = Math.round(minutes / 60);
  return `actualizado hace ${hours} ${hours === 1 ? 'hora' : 'horas'}`;
}

const blendedPrice = (m: VantiosModelDto) => m.inputMicroUsdPerMtok + m.outputMicroUsdPerMtok;

/**
 * The models compared for a level: the saved one, the one picked and not yet saved, the one the
 * person added from the whole catalogue, and then the catalogue models with the closest price.
 */
export function candidatesFor(
  catalog: VantiosModelDto[],
  saved: string,
  picked: string,
  extra: string | undefined,
): string[] {
  const reference = catalog.find((m) => m.id === saved);
  const distance = (m: VantiosModelDto) => Math.abs(blendedPrice(m) - (reference ? blendedPrice(reference) : 0));
  const nearest = catalog
    .slice()
    .sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id))
    .map((m) => m.id);
  const ordered = [saved, picked, extra ?? '', ...nearest].filter(Boolean);
  return [...new Set(ordered)].slice(0, CANDIDATES);
}

/** What a candidate would cost over the month, and against what is spent today with the saved model. */
type Cost = { monthMicro: number; deltaMicro: number; overBudget: boolean };

function CostBlock({ cost, current }: { cost: Cost | null; current: boolean }) {
  return (
    <div className="mt-auto border-t border-border-subtle pt-2.5">
      <span className="text-xs text-text-muted">Costo mensual estimado</span>
      <p className="font-display text-xl font-bold tabular-nums text-text-main">
        {cost ? formatUsd(microToCents(cost.monthMicro)) : '—'} <small className="text-xs font-semibold text-text-muted">/ mes</small>
      </p>
      {cost === null ? (
        <p className="mt-1 text-xs text-text-muted">Todavía no hay consumo este mes para estimarlo.</p>
      ) : current ? (
        <p className="mt-1 text-xs text-text-muted">Es lo que gastás hoy con este modelo.</p>
      ) : Math.abs(cost.deltaMicro) < MICRO_PER_CENT / 2 ? (
        <p className="mt-1 text-xs text-text-muted">Sin diferencia.</p>
      ) : (
        <>
          <p className="mt-1">
            <Pill tone={cost.deltaMicro > 0 ? 'bad' : 'ok'}>
              {cost.deltaMicro > 0 ? '+' : '−'}
              {formatUsd(microToCents(Math.abs(cost.deltaMicro)))} por mes
            </Pill>
          </p>
          {cost.overBudget ? (
            <p className="mt-1 text-xs font-semibold text-status-danger">
              Con este modelo el mes superaría el presupuesto.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function CandidateCard({
  tier,
  id,
  model,
  state,
  cost,
  onUse,
  onUndo,
}: {
  tier: Tier;
  id: string;
  model: VantiosModelDto | undefined;
  state: 'current' | 'chosen' | 'other';
  cost: Cost | null;
  onUse: () => void;
  onUndo: () => void;
}) {
  const name = model?.name ?? id;
  return (
    <article
      aria-label={name}
      className={`flex flex-col gap-3 rounded-xl border p-3.5 ${
        state === 'chosen'
          ? 'border-primary bg-primary-soft'
          : state === 'current'
            ? 'border-border-subtle bg-background'
            : 'border-border-subtle bg-surface'
      }`}
    >
      <div className="flex min-h-6 flex-wrap items-start gap-1">
        {state === 'current' ? <Pill tone="neutral">Modelo actual</Pill> : null}
        {state === 'chosen' ? <Pill tone="info">Elegido, sin guardar</Pill> : null}
      </div>
      <div className="min-w-0">
        <h4 className="text-sm font-bold text-text-main">{name}</h4>
        <code className="block break-all font-mono text-xs text-text-muted">{id}</code>
      </div>
      {model ? (
        <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1.5 text-sm">
          <dt className="text-text-muted">Entrada / 1 M</dt>
          <dd className="text-right font-semibold tabular-nums">{model.inputPriceDisplay}</dd>
          <dt className="text-text-muted">Salida / 1 M</dt>
          <dd className="text-right font-semibold tabular-nums">{model.outputPriceDisplay}</dd>
          <dt className="text-text-muted">Contexto</dt>
          <dd className="text-right font-semibold">{contextText(model.contextLength)}</dd>
          <dt className="text-text-muted">Herramientas</dt>
          <dd className="text-right font-semibold">Sí</dd>
        </dl>
      ) : (
        <p className="text-xs text-status-warning">Este modelo no está en el catálogo actual.</p>
      )}
      <CostBlock cost={cost} current={state === 'current'} />
      {state === 'current' ? (
        <button type="button" className={btnTouch} disabled>
          En uso para {tier.name}
        </button>
      ) : state === 'chosen' ? (
        <button type="button" className={btnTouch} onClick={onUndo}>
          Deshacer elección
        </button>
      ) : (
        <button type="button" className={btnPrimaryTouch} onClick={onUse}>
          Usar para {tier.name}
        </button>
      )}
    </article>
  );
}

function CatalogNote({ catalog, retry }: { catalog: VantiosModelCatalogDto; retry: () => void }) {
  if (catalog.source === 'fallback') {
    return (
      <div
        role="status"
        className="flex gap-2.5 rounded-xl border border-status-warning bg-status-warning-soft p-3.5 text-xs text-status-warning"
      >
        <div>
          <b className="block text-[13px]">Copia local del catálogo</b>
          <p className="mt-0.5 text-text-main">
            No se pudo consultar el catálogo de OpenRouter: se muestra una lista básica con precios de referencia.
          </p>
          <button type="button" className={`${btnTouch} mt-2`} onClick={retry}>
            Reintentar el catálogo
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5 rounded-xl border border-border-subtle bg-surface p-3.5 text-xs shadow-sm">
      <span aria-hidden="true" className="mt-1.5 h-2 w-2 flex-none rounded-full bg-status-success" />
      <div>
        <b className="block text-[13px] text-text-main">Catálogo de OpenRouter en vivo</b>
        <p className="mt-0.5 text-text-muted">
          Solo modelos que pueden usar herramientas. Precios reales, {ageText(catalog.fetchedAt)}.
        </p>
      </div>
    </div>
  );
}

/**
 * The state of the Modelos page: the saved models, the draft being edited and the save, which goes
 * to `PUT /admin/vantios/models-settings` (grant `tool.vantios-models:execute`, S26) and never touches the rest of
 * the settings.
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
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      toast({ title: 'Modelos de VantiOS guardados', type: 'success' });
    } catch (err) {
      if (err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: 'No se pudo guardar. Tus cambios siguen acá.',
          description: err instanceof Error ? err.message : undefined,
          type: 'error',
        });
      }
    } finally {
      setSaving(false);
    }
  };
  return { saved, draft, errors, saving, dirty, update, discard, save };
}

function ModelsForm({ initial, budgetCents }: { initial: VantiosModelsSettingsDto; budgetCents: number }) {
  const editor = useModelsEditor(initial);
  const { draft, saved, errors, update } = editor;
  const [tierKey, setTierKey] = useState<Tier['key']>(TIERS[0].key);
  const [extra, setExtra] = useState<Partial<Record<Tier['key'], string>>>({});

  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const usage = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });

  const tier = TIERS.find((t) => t.key === tierKey) ?? TIERS[0];
  const catalog = models.data?.models ?? [];
  const month: { usage: VantiosUsageDto; projected: number } | null = usage.data
    ? { usage: usage.data, projected: projectedMonthMicro(usage.data) }
    : null;

  const savedId = saved[tier.field];
  const pickedId = draft[tier.field];
  const ids = candidatesFor(catalog, savedId, pickedId, extra[tier.key]);

  // This month's tokens of the saved model, priced as if each candidate had answered instead.
  const base = month ? modelUsage(month.usage, savedId) : undefined;
  const spent = month?.usage.monthToDateMicroUsd ?? 0;
  const baseMonth = base && month ? scaleToMonth(base.costMicroUsd, spent, month.projected) : null;
  const costOf = (model: VantiosModelDto | undefined, id: string): Cost | null => {
    if (!month || spent <= 0 || baseMonth === null || !base) return null;
    if (id === savedId) return { monthMicro: baseMonth, deltaMicro: 0, overBudget: false };
    if (!model) return null;
    const monthMicro = scaleToMonth(
      costMicro(base.tokensIn, base.tokensOut, model.inputMicroUsdPerMtok, model.outputMicroUsdPerMtok),
      spent,
      month.projected,
    );
    const deltaMicro = monthMicro - baseMonth;
    return {
      monthMicro,
      deltaMicro,
      overBudget: deltaMicro > 0 && month.projected + deltaMicro > budgetCents * MICRO_PER_CENT,
    };
  };

  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TIERS[(index + step + TIERS.length) % TIERS.length];
    setTierKey(next.key);
    document.getElementById(`tab-${next.key}`)?.focus();
  };

  const others = catalog.filter((m) => !ids.slice(0, CANDIDATES - 1).includes(m.id));
  const sharedWith = tiersUsing(saved, savedId).filter((t) => t.key !== tier.key);

  return (
    <EditorForm editor={editor}>
      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
        <div className="flex flex-col gap-3">
          <div role="tablist" aria-orientation="vertical" aria-label="Modelo de VantiOS" className="flex flex-col gap-2">
            {TIERS.map((t, index) => {
              const selected = t.key === tierKey;
              const changed = draft[t.field] !== saved[t.field];
              const model = catalog.find((m) => m.id === draft[t.field]);
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  id={`tab-${t.key}`}
                  aria-selected={selected}
                  aria-controls="tier-panel"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setTierKey(t.key)}
                  onKeyDown={(e) => onTabKey(e, index)}
                  className={`flex min-h-11 flex-col gap-1 rounded-xl border p-3 text-left shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    selected
                      ? 'border-primary bg-primary-soft shadow-inset-primary'
                      : 'border-border-subtle bg-surface hover:border-border-strong'
                  }`}
                >
                  <span className="flex items-center justify-between gap-2 text-sm font-bold text-text-main">
                    {t.name}
                    <Pill tone={changed ? 'warn' : t.tag.tone}>{changed ? 'Cambio sin guardar' : t.tag.text}</Pill>
                  </span>
                  <span className="font-semibold text-text-main">{model?.name ?? draft[t.field]}</span>
                  {model ? (
                    <span className="text-xs text-text-muted">
                      Entrada {model.inputPriceDisplay} · Salida {model.outputPriceDisplay} por 1 M
                    </span>
                  ) : null}
                  <span className="text-xs text-text-muted">{t.use}</span>
                </button>
              );
            })}
          </div>
          {models.data ? <CatalogNote catalog={models.data} retry={() => void models.refetch()} /> : null}
        </div>

        <section
          id="tier-panel"
          role="tabpanel"
          aria-labelledby={`tab-${tier.key}`}
          className="rounded-xl border border-border-subtle bg-surface p-4 shadow-sm"
        >
          <header className="mb-3 flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-text-main">{tier.name}</h2>
              <p className="mt-0.5 text-sm text-text-muted">{tier.use}</p>
            </div>
            <Pill tone={tier.tag.tone}>{tier.tag.text}</Pill>
          </header>

          {models.isPending ? (
            <p className="text-sm text-text-muted">Cargando el catálogo de modelos…</p>
          ) : models.isError ? (
            <Field id={tier.field} label={tier.name} error={errors[`/${tier.field}`]}>
              {(aria) => (
                <ModelPicker
                  id={aria.id}
                  aria={aria}
                  value={draft[tier.field]}
                  onChange={(v) => update({ [tier.field]: v })}
                  state={{ status: 'error', retry: () => void models.refetch() }}
                />
              )}
            </Field>
          ) : (
            <>
              {errors[`/${tier.field}`] ? (
                <p role="alert" className="mb-3 text-sm font-medium text-status-danger">
                  {errors[`/${tier.field}`]}
                </p>
              ) : null}
              <div className="grid gap-3 md:grid-cols-3">
                {ids.map((id) => {
                  const model = catalog.find((m) => m.id === id);
                  return (
                    <CandidateCard
                      key={id}
                      tier={tier}
                      id={id}
                      model={model}
                      state={id === savedId ? 'current' : id === pickedId ? 'chosen' : 'other'}
                      cost={costOf(model, id)}
                      onUse={() => update({ [tier.field]: id })}
                      onUndo={() => update({ [tier.field]: savedId })}
                    />
                  );
                })}
              </div>
              <div className="mt-4 flex flex-col gap-3 border-t border-border-subtle pt-4 sm:flex-row sm:items-end">
                <div className="max-w-md flex-1">
                  <Field id="compare-other" label="Comparar con otro modelo del catálogo">
                    {(aria) => (
                      <select
                        {...aria}
                        className={inputTouch}
                        value={extra[tier.key] ?? ''}
                        onChange={(e) => setExtra((prev) => ({ ...prev, [tier.key]: e.target.value || undefined }))}
                      >
                        <option value="">Elegir un modelo…</option>
                        {others.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} · {m.id}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </div>
                <p className="max-w-xs text-xs text-text-muted">
                  {models.data?.source === 'fallback'
                    ? `Con la copia local solo hay ${catalog.length} modelos para elegir.`
                    : 'Podés elegir cualquier modelo de OpenRouter que use herramientas.'}
                </p>
              </div>
              <p className="mt-3 text-xs text-text-muted">
                El costo mensual estimado vuelve a pricear los tokens que usó este mes el modelo guardado con los
                precios de cada candidato y los proyecta a fin de mes.
                {sharedWith.length > 0
                  ? ` Este modelo también es el ${sharedWith.map((t) => t.name.toLowerCase()).join(' y ')}: el estimado cuenta todo su consumo.`
                  : ''}
              </p>
            </>
          )}
        </section>
      </div>
    </EditorForm>
  );
}

/**
 * The saved models, or the reason they cannot be shown. The route needs the grant `tool.vantios-models:execute`
 * (S26): a 403 here means this account does not hold it (the menu never offers the page then).
 */
function ModelsLoader({ budgetCents }: { budgetCents: number }) {
  const query = useQuery({ queryKey: MODELS_SETTINGS_KEY, queryFn: vantiosAdmin.getModelsSettings, retry: false });
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
  if (query.isPending) return <p className="text-sm text-text-muted">Cargando los modelos de VantiOS…</p>;
  if (forbidden) {
    return (
      <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
        Tu cuenta no tiene permiso para ver ni cambiar los modelos de VantiOS. Pedile a un administrador que te lo asigne en Conjuntos de permisos.
      </p>
    );
  }
  if (query.isError) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
      >
        <p>{query.error.message || 'No se pudieron cargar los modelos.'}</p>
        <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
          Reintentar
        </button>
      </div>
    );
  }
  return <ModelsForm initial={query.data} budgetCents={budgetCents} />;
}

/**
 * Setup → VantiOS → Modelos (artboard 03, S20-S21, S26): the principal and the savings model, each
 * against the closest ones of the real OpenRouter catalogue, and what changing it would cost this
 * month. "Usar para <modelo>" only marks an unsaved change; Guardar applies it. Only for whoever
 * holds the grant `tool.vantios-models:execute`; the budget is
 * read from the settings only to warn when a model would pass it.
 */
export function VantiosModelsPage() {
  return (
    <SettingsPageFrame
      title="Modelos"
      description="Qué modelo usa VantiOS para responder y cuál cuando se llega al presupuesto, y cuánto cuesta cambiarlo."
    >
      {(settings) => <ModelsLoader budgetCents={settings.monthlyBudgetCents} />}
    </SettingsPageFrame>
  );
}
