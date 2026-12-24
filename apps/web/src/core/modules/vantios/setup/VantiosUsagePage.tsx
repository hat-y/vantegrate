'use client';

import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import React, { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type {
  VantiosConversationCostDto,
  VantiosLimitAction,
  VantiosModelDto,
  VantiosSettingsDto,
} from '@vantegrate/api-types';
import { MODELS_KEY, USAGE_KEY, vantiosAdmin } from './adminClient';
import { formatCount } from './conversationsFormat';
import { formatUsd } from './money';
import { EditorForm, SettingsPageFrame, useSettingsEditor } from './settingsEditor';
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
import {
  PersonLink,
  SetupBoxRow,
  SetupPanel,
  SetupPanelStat,
  SetupPanelStats,
} from '@/core/setup/components/ui';
import { VantiosLogo } from '../VantiosLogo';
import { AppCard, MODEL_PAGE, PeopleCard, TierCard } from './usageBreakdown';
import { LimitSections } from './usageLimits';

// The api-types package has no runtime module: enum values are written as their wire strings.
const PAUSE = 'pause' as VantiosLimitAction;

const usd = (micro: number) => formatUsd(microToCents(micro));

/** What a conversation of this month cost; the server sends it only to who may see conversations. */
function ConversationCost({ cost }: { cost: VantiosConversationCostDto }) {
  const { conversations, costMicroUsd } = cost;
  return (
    <SetupPanelStat
      label="Por conversación"
      value={costMicroUsd > 0 && microToCents(costMicroUsd) === 0 ? 'Menos de US$ 0,01' : usd(costMicroUsd)}
      hint={`Calculado sobre ${formatCount(conversations)} ${
        conversations === 1 ? 'conversación guardada' : 'conversaciones guardadas'
      } de este mes. No cuenta las pruebas, la voz ni las búsquedas.`}
    />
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
      : 'VantiOS va a responder con el modelo económico.';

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
                  : `VantiOS responde con el modelo económico hasta el 1 de ${nextMonthName(month)}.`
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
            icon={<VantiosLogo size={36} />}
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
              {usage.costPerConversation ? (
                <ConversationCost cost={usage.costPerConversation} />
              ) : (
                <SetupPanelStat
                  label="Mayor parte del gasto"
                  value={topUser && spent > 0 ? `${sharePercent(topUser.costMicroUsd, spent)} %` : '—'}
                  hint={
                    topUser && spent > 0
                      ? (
                          <>
                            <PersonLink id={topUser.userId} name={topUser.name} className="text-inherit" />
                            {` · ${usage.users.length} ${usage.users.length === 1 ? 'persona lo usó' : 'personas lo usaron'}`}
                          </>
                        )
                      : 'Nadie lo usó todavía'
                  }
                />
              )}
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
    </EditorForm>
  );
}

const subscribeToHash = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

/** The models moved to their own page: an old link to their section here goes there. */
function ToModelPage() {
  const router = useRouter();
  useEffect(() => router.replace(MODEL_PAGE), [router]);
  return null;
}

/**
 * Setup → VantiOS → Consumo y topes (artboard 03/04, S20-S21): this month's spend, the pace to
 * the end of the month, who spent it (consumption and share, no per-person cap: it is hidden
 * behind `VANTIOS_USER_CAP_UI_ENABLED`), and the client's budget, alert and cap policy.
 * Needs `setup:manage`.
 */
export function VantiosUsagePage({ canChooseModels = false }: { canChooseModels?: boolean }) {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => '');
  return (
    <>
    {canChooseModels && hash === '#modelos' ? <ToModelPage /> : null}
    <SettingsPageFrame
      title="Consumo y topes"
      description="Cuánto se gasta y hasta dónde."
    >
      {(settings) => <UsageForm initial={settings} canChooseModels={canChooseModels} />}
    </SettingsPageFrame>
    </>
  );
}
