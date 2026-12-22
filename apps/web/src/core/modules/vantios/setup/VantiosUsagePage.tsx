'use client';

import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type {
  VantiosLimitAction,
  VantiosModelDto,
  VantiosModelsSettingsDto,
  VantiosSettingsDto,
  VantiosUsageDto,
} from '@vantegrate/api-types';
import { MODELS_KEY, USAGE_KEY, vantiosAdmin } from './adminClient';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import { formatUsd } from './money';
import { type SettingsEditor, EditorForm, SettingsPageFrame, useSettingsEditor } from './settingsEditor';
import { tiersUsing, type TierKey } from './tiers';
import { UsageChart } from './UsageChart';
import {
  MICRO_PER_CENT,
  microToCents,
  monthName,
  monthSeries,
  nextMonthName,
  projectedMonthMicro,
  sharePercent,
} from './usageMath';
import { BarList } from '@/core/components/ui/BarList';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import {
  SetupBoxRow,
  SetupPanel,
  SetupPanelStat,
  SetupPanelStats,
  SetupRadio,
  SetupRowCard,
  SetupSection,
} from '@/core/setup/components/ui';
import { VantiosMark } from '../parts';
import { Field, inputClass } from './ui';
import { VantiosModelsSection } from './VantiosModelsSection';

// The api-types package has no runtime module: enum values are written as their wire strings.
const DEGRADE = 'degrade' as VantiosLimitAction;
const PAUSE = 'pause' as VantiosLimitAction;

const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const usd = (micro: number) => formatUsd(microToCents(micro));

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-7 text-center text-sm text-text-muted">
      <b className="text-text-main">{title}</b>
      <span>{children}</span>
    </div>
  );
}

function Bar({ percent, label }: { percent: number; label: string }) {
  const shown = Math.min(100, percent);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      className="relative h-2 overflow-hidden rounded-full bg-surface-alt"
    >
      <i className="block h-full origin-left rounded-full bg-primary" style={{ transform: `scaleX(${shown / 100})` }} />
    </div>
  );
}

/** The budget bar of the navy panel, in gold. */
function BudgetBar({ percent }: { percent: number }) {
  const shown = Math.min(100, percent);
  return (
    <div
      role="progressbar"
      aria-label="Consumo del mes"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      className="h-2 overflow-hidden rounded-full bg-panel-line"
    >
      <i
        className="block h-full origin-left rounded-full bg-panel-accent motion-safe:transition-transform"
        style={{ transform: `scaleX(${shown / 100})` }}
      />
    </div>
  );
}

const hint = 'text-sm text-text-muted';

type Row = { model: string; label: string; usage: VantiosUsageDto['byModel'][number] };

/** One ledger row per model, with the role(s) it has in the saved settings (principal, ahorro). */
function modelRows(usage: VantiosUsageDto, saved: VantiosModelsSettingsDto): Row[] {
  return usage.byModel.map((m) => {
    const tiers = tiersUsing(saved, m.model);
    return {
      model: m.model,
      label: tiers.length > 0 ? tiers.map((t) => t.name).join(' y ') : 'Otro modelo',
      usage: m,
    };
  });
}

/** Width of the card (px) under which its table shows rows as blocks. */
const CARDS_UNDER = 460;

function CapState({ user }: { user: VantiosUsageDto['users'][number] }) {
  if (user.capCents == null) return <span className="text-text-muted">Sin tope</span>;
  if (user.capReached) {
    return <span className="font-semibold text-status-danger">Tope alcanzado ({formatUsd(user.capCents)})</span>;
  }
  return (
    <span className="text-text-muted">
      {user.capPercent ?? 0} % de {formatUsd(user.capCents)}
    </span>
  );
}

const personColumns = (total: number): DataTableColumn<VantiosUsageDto['users'][number]>[] => [
  {
    key: 'person',
    header: 'Persona',
    minWidth: 170,
    rowHeader: true,
    cell: (u) => (
      <b className="block truncate font-semibold text-text-main" title={u.name}>
        {u.name}
      </b>
    ),
  },
  {
    key: 'cost',
    header: 'Consumo del mes',
    width: 170,
    align: 'right',
    cellClassName: 'font-semibold tabular-nums',
    cell: (u) => formatUsd(u.costCents),
  },
  {
    key: 'share',
    header: 'Parte del gasto',
    minWidth: 170,
    cell: (u) => {
      const share = sharePercent(u.costMicroUsd, total);
      return (
        <span className="flex items-center gap-2">
          <span className="min-w-16 flex-1">
            <Bar percent={share} label={`Parte del gasto de ${u.name}`} />
          </span>
          <span className="w-10 text-right text-xs font-semibold tabular-nums">{share} %</span>
        </span>
      );
    },
  },
  ...(VANTIOS_USER_CAP_UI_ENABLED
    ? [
        {
          key: 'cap',
          header: 'Tope',
          width: 190,
          cell: (u: VantiosUsageDto['users'][number]) => <CapState user={u} />,
        },
      ]
    : []),
];

function TierCard({
  usage,
  saved,
  names,
  canChooseModels,
}: {
  usage: VantiosUsageDto;
  saved: VantiosModelsSettingsDto;
  names: Map<string, string>;
  canChooseModels: boolean;
}) {
  const rows = modelRows(usage, saved);
  const total = usage.monthToDateMicroUsd;
  return (
    <SetupSection
      id="tier"
      title="Por modelo"
      actions={
        canChooseModels ? (
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 sm:min-h-6"
            href="#modelos"
          >
            Ver modelo
          </Link>
        ) : null
      }
    >
      {rows.length === 0 ? (
        <Empty title="Sin llamadas a modelos este mes">Acá se reparte el gasto entre el modelo principal y el de ahorro.</Empty>
      ) : (
        <BarList
          layout="above"
          label="Gasto por modelo"
          max={total}
          bars={rows.map((r) => ({
            key: r.model,
            label: names.get(r.model) ?? r.model,
            value: r.usage.costMicroUsd,
            detail: `${r.label} · ${sharePercent(r.usage.costMicroUsd, total)} %`,
            amount: usd(r.usage.costMicroUsd),
            note: `${nf0.format(r.usage.calls)} llamadas · tokens: ${nf1.format(r.usage.tokensIn / 1e6)} M de entrada, ${nf1.format(r.usage.tokensOut / 1e6)} M de salida`,
          }))}
        />
      )}
    </SetupSection>
  );
}

function AppCard({ usage }: { usage: VantiosUsageDto }) {
  const total = usage.monthToDateMicroUsd;
  return (
    <SetupSection id="app" title="Por app" hint="«Sin app» reúne lo que no sale de una conversación, como la voz.">
      {usage.byApp.length === 0 ? (
        <Empty title="Sin consumo por app este mes">Acá se reparte el gasto entre Arconte y Sellium.</Empty>
      ) : (
        <BarList
          layout="above"
          label="Gasto del mes por app"
          max={total}
          bars={usage.byApp.map((a) => ({
            key: a.app ?? 'none',
            label: a.label,
            value: a.costMicroUsd,
            detail: `${sharePercent(a.costMicroUsd, total)} % · ${nf0.format(a.uses)} usos`,
            amount: usd(a.costMicroUsd),
          }))}
        />
      )}
    </SetupSection>
  );
}

function PeopleCard({ usage }: { usage: VantiosUsageDto }) {
  const total = usage.monthToDateMicroUsd;
  return (
    <SetupSection
      id="people"
      title="Consumo por persona"
      hint="Ordenado por gasto del mes. La parte es el porcentaje del gasto total."
    >
      {usage.users.length === 0 ? (
        <Empty title="Nadie usó VantiOS este mes">
          Acá vas a ver cuánto consumió cada persona y qué parte del gasto es suya.
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border-subtle">
          <DataTable
            rows={usage.users}
            columns={personColumns(total)}
            rowKey={(u) => u.userId}
            ariaLabel="Consumo del mes por persona"
            cardBreakpoint={CARDS_UNDER}
            renderMobileCard={(u) => (
              <SetupRowCard
                title={u.name}
                lines={[
                  `${sharePercent(u.costMicroUsd, total)} % del gasto`,
                  VANTIOS_USER_CAP_UI_ENABLED ? <CapState key="cap" user={u} /> : null,
                ]}
                aside={<b className="tabular-nums">{formatUsd(u.costCents)}</b>}
              />
            )}
          />
        </div>
      )}
    </SetupSection>
  );
}

function LimitSections({
  editor,
  lightModelName,
  effect,
  renewal,
}: {
  editor: SettingsEditor;
  lightModelName: string;
  effect: string;
  renewal: string;
}) {
  const { draft, errors, update } = editor;
  return (
    <>
      <SetupSection id="caps" layout="split" title="Presupuesto" hint={renewal}>
        <Field
          id="budget"
          label="Presupuesto mensual del cliente (USD)"
          hint="Se guarda en centavos, sin redondeos. Se renueva el día 1 de cada mes a las 00:00, hora de Buenos Aires."
          error={errors['/monthlyBudgetCents']}
        >
          {(aria) => (
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                US$
              </span>
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                className={`${inputClass} text-right tabular-nums`}
                value={editor.budgetText}
                onChange={(e) => editor.onBudgetChange(e.target.value)}
                onBlur={editor.onBudgetBlur}
              />
            </div>
          )}
        </Field>
        <Field
          id="warnAtPercent"
          label="Avisar al llegar a (%)"
          hint="Se avisa a quienes tienen el permiso «Ver consumo» y se muestra un banner."
          error={errors['/warnAtPercent']}
        >
          {(aria) => (
            <input
              {...aria}
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              step={1}
              className={`${inputClass} text-right tabular-nums`}
              value={draft.warnAtPercent}
              onChange={(e) => update({ warnAtPercent: Number.parseInt(e.target.value, 10) || 0 })}
            />
          )}
        </Field>
        {VANTIOS_USER_CAP_UI_ENABLED ? (
          <Field
            id="userCap"
            label="Tope mensual por persona (opcional)"
            hint="En USD, se guarda en centavos. Vacío = sin tope por persona. Cada persona tiene el suyo: al llegar, se aplica «Al llegar al presupuesto» solo a esa persona y el resto sigue."
            error={errors['/userMonthlyCapCents']}
          >
            {(aria) => (
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                  US$
                </span>
                <input
                  {...aria}
                  type="text"
                  inputMode="decimal"
                  placeholder="Sin tope"
                  className={`${inputClass} text-right tabular-nums`}
                  value={editor.capInput}
                  onChange={(e) => editor.onCapChange(e.target.value)}
                  onBlur={editor.onCapBlur}
                />
              </div>
            )}
          </Field>
        ) : null}
      </SetupSection>
      <SetupSection id="on-limit" layout="split" title="Al llegar al tope" hint="Qué hace VantiOS.">
        <div role="radiogroup" aria-labelledby="h-on-limit">
          {(
            [
              [
                DEGRADE,
                'Seguir con un modelo más económico',
                `VantiOS sigue respondiendo, con menos capacidad (${lightModelName}), hasta que arranque el mes siguiente, para todas las personas del cliente.`,
              ],
              [
                PAUSE,
                'Pausar VantiOS',
                'El chat avisa que está en pausa y no gasta nada más hasta el 1 del mes siguiente, para todas las personas del cliente.',
              ],
            ] as const
          ).map(([value, title, text]) => (
            <SetupRadio
              key={value}
              name="onLimit"
              value={value}
              checked={draft.onLimit === value}
              onChange={() => update({ onLimit: value })}
              label={title}
              hint={text}
            />
          ))}
        </div>
        <p className="border-t border-border-subtle pt-3 text-xs text-text-muted" aria-live="polite">
          {effect}
        </p>
      </SetupSection>
    </>
  );
}

function UsageForm({ initial, canChooseModels }: { initial: VantiosSettingsDto; canChooseModels: boolean }) {
  const editor = useSettingsEditor(initial);
  const { draft, saved } = editor;
  const usageQuery = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  // The catalogue (model names) needs the models grant: without it the ids are shown as they are.
  const models = useQuery({
    queryKey: MODELS_KEY,
    queryFn: vantiosAdmin.getModels,
    retry: false,
    enabled: canChooseModels,
  });
  const names = new Map<string, string>((models.data?.models ?? []).map((m: VantiosModelDto) => [m.id, m.name]));

  const usage = usageQuery.data;
  const budgetMicro = draft.monthlyBudgetCents * MICRO_PER_CENT;
  const spent = usage?.monthToDateMicroUsd ?? 0;
  const projected = usage ? projectedMonthMicro(usage) : 0;
  const pct = sharePercent(spent, budgetMicro);
  const projectedPct = sharePercent(projected, budgetMicro);
  const warn = draft.warnAtPercent;
  const noBudget = budgetMicro <= 0;
  const reached = usage ? (noBudget ? spent > 0 : pct >= 100) : false;
  const warned = usage ? (noBudget ? spent > 0 : pct >= warn) : false;
  const month = usage?.monthStart ?? '';
  const todayDay = usage ? Number(usage.today.slice(8, 10)) : 0;
  const topUser = usage?.users[0];
  const lightModelName = names.get(draft.lightModel) ?? draft.lightModel;
  const after =
    draft.onLimit === PAUSE
      ? 'VantiOS se pausa hasta el próximo mes.'
      : 'VantiOS va a responder con el modelo ligero.';

  const remaining = Math.max(budgetMicro - spent, 0);
  const daysLeft = usage ? usage.daysInMonth - todayDay : 0;
  const difference = budgetMicro - projected;
  const status =
    spent === 0
      ? 'Sin datos todavía'
      : projectedPct > 100
        ? 'Supera el presupuesto'
        : projectedPct >= warn
          ? 'Cerca del tope'
          : 'Dentro del presupuesto';
  const renewal = usage
    ? `Se renueva el 1 de ${nextMonthName(month)}. Aviso al ${warn}\u00a0% (${usd((budgetMicro * warn) / 100)}).`
    : 'Se renueva cada mes.';

  const effect = !usage
    ? ''
    : spent === 0
      ? 'Con este presupuesto, nada está afectado todavía.'
      : reached
        ? 'Con este presupuesto hoy: el límite ya está aplicado.'
        : warned
          ? 'Con este presupuesto hoy: 1 aviso activo.'
          : 'Con este presupuesto hoy: el cliente está dentro del aviso.';

  return (
    <EditorForm editor={editor} className="space-y-5">
      {usage && (reached || warned) ? (
        <p
          role="status"
          className={`rounded-lg border p-3 text-sm font-medium ${
            reached
              ? 'border-status-danger bg-status-danger-soft text-status-danger'
              : 'border-status-warning bg-status-warning-soft text-status-warning'
          }`}
        >
          {reached
            ? `El cliente llegó al presupuesto de ${formatUsd(draft.monthlyBudgetCents)}. ${
                draft.onLimit === PAUSE
                  ? `VantiOS está en pausa para todos hasta el 1 de ${nextMonthName(month)}.`
                  : `VantiOS responde con el modelo ligero hasta el 1 de ${nextMonthName(month)}.`
              }`
            : `Tu equipo usó el ${pct} % del tope mensual (${usd(spent)} de ${formatUsd(draft.monthlyBudgetCents)}). Al llegar al 100 %, ${after}`}
        </p>
      ) : null}

      {usageQuery.isPending ? (
        // As tall as the screen: the settings below do not move in view when the figures arrive.
        <div key="loading" aria-busy="true" className="min-h-dvh rounded-xl bg-surface-alt p-5">
          <p className="text-sm text-text-muted">Cargando consumo…</p>
        </div>
      ) : usageQuery.isError ? (
        <LoadFailure message="No se pudo cargar el consumo del mes." onRetry={() => void usageQuery.refetch()} />
      ) : null}

      {usage ? (
        <>
          <SetupPanel
            id="consumo"
            icon={<VantiosMark size={32} />}
            title={`${usd(spent)} de ${formatUsd(draft.monthlyBudgetCents)}`}
            subtitle={`Gastado al ${todayDay} de ${monthName(month)}`}
            status={status}
          >
            <SetupPanelStats>
              <SetupPanelStat
                label="Presupuesto usado"
                value={`${pct} %`}
                hint={`Pasó el ${sharePercent(todayDay, usage.daysInMonth)} % del mes`}
              >
                <BudgetBar percent={pct} />
              </SetupPanelStat>
              <SetupPanelStat
                label="Proyección a fin de mes"
                value={spent === 0 ? '—' : usd(projected)}
                hint={
                  spent === 0 || noBudget
                    ? undefined
                    : `${usd(Math.abs(difference))} ${difference >= 0 ? 'menos' : 'más'} que el tope`
                }
              />
              <SetupPanelStat
                label="Quedan"
                value={noBudget ? '—' : usd(remaining)}
                hint={!noBudget && daysLeft > 0 ? `Unos ${usd(Math.round(remaining / daysLeft))} por día` : undefined}
              />
              <SetupPanelStat
                label="Mayor parte del gasto"
                value={topUser && spent > 0 ? `${sharePercent(topUser.costMicroUsd, spent)} %` : '—'}
                hint={
                  topUser && spent > 0
                    ? `${topUser.name} · ${usage.users.length} ${usage.users.length === 1 ? 'persona lo usó' : 'personas lo usaron'}`
                    : 'Nadie lo usó todavía'
                }
              />
            </SetupPanelStats>
            <div className="mt-5 border-t border-panel-line pt-5">
              <h3 className="mb-3 text-base font-semibold">Gasto por día</h3>
              {spent === 0 ? (
                <div className="py-4 text-sm">
                  <b>Todavía no hay consumo este mes</b>
                  <p className="text-panel-muted">Cuando alguien use VantiOS vas a ver acá el gasto de cada día.</p>
                </div>
              ) : (
                <UsageChart
                  days={monthSeries(usage)}
                  paceMicro={Math.round(budgetMicro / usage.daysInMonth)}
                  todayDay={todayDay}
                  monthName={monthName(month)}
                  spentMicro={spent}
                  projectedMicro={projected}
                />
              )}
            </div>
          </SetupPanel>
          <SetupBoxRow>
            <AppCard usage={usage} />
            <TierCard usage={usage} saved={saved} names={names} canChooseModels={canChooseModels} />
          </SetupBoxRow>
          <PeopleCard usage={usage} />
        </>
      ) : null}

      <LimitSections editor={editor} lightModelName={lightModelName} effect={effect} renewal={renewal} />
      {canChooseModels ? (
        <VantiosModelsSection budgetCents={draft.monthlyBudgetCents} onSaved={editor.applyModels} />
      ) : null}
    </EditorForm>
  );
}

/**
 * Setup → VantiOS → Consumo y topes (artboard 03/04, S20-S21): this month's spend, the pace to
 * the end of the month, who spent it (consumption and share, no per-person cap: it is hidden
 * behind `VANTIOS_USER_CAP_UI_ENABLED`), and the client's budget, alert and cap policy.
 * Needs `setup:manage`.
 */
export function VantiosUsagePage({ canChooseModels = false }: { canChooseModels?: boolean }) {
  return (
    <SettingsPageFrame
      title="Consumo y topes"
      description="Cuánto se gasta y hasta dónde."
    >
      {(settings) => <UsageForm initial={settings} canChooseModels={canChooseModels} />}
    </SettingsPageFrame>
  );
}
