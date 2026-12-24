'use client';

import React from 'react';
import type { AiCapDto, AiUsageDto } from '@vantegrate/api-types';
import { SetupPanel, SetupPanelStat, SetupPanelStats } from '@/core/setup/components/ui';
import { allUnknown, capState, costText, unknownUses } from './aiUsage';
import { formatUsd } from './money';
import { UsageChart } from './UsageChart';
import { microToCents, monthName, monthSeries, projectedMonthMicro, sharePercent } from './usageMath';
import { capStatus } from './usageLimits';

const usd = (micro: number) => formatUsd(microToCents(micro));

/** The cap bar of the navy panel, in gold. */
function CapBar({ percent }: { percent: number }) {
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

/**
 * The month of the company or of one application: spend, cap, projection and each day. Without a
 * cap nothing that depends on one is drawn, and a figure without data is left out.
 */
export function AiSpendPanel({
  data,
  cap,
  icon,
  noCapStatus,
  uncapped,
  extra,
}: {
  data: AiUsageDto;
  cap: AiCapDto | undefined;
  icon?: React.ReactNode;
  noCapStatus: string;
  /** Figures that take the place of the cap's when there is none. */
  uncapped?: { before?: React.ReactNode; after?: React.ReactNode };
  extra?: React.ReactNode;
}) {
  const spent = data.costMicroUsd;
  const unknown = allUnknown(data);
  const month = monthName(data.monthStart);
  const todayDay = Number(data.today.slice(8, 10));
  const series = { ...data, monthToDateMicroUsd: spent };
  const projected = projectedMonthMicro(series);
  const state = cap ? capState(spent, cap) : null;
  const remaining = state ? Math.max(state.capMicro - spent, 0) : 0;
  const daysLeft = data.daysInMonth - todayDay;
  const difference = state ? state.capMicro - projected : 0;
  const figure = costText(data);
  const title = cap && !unknown ? `${figure} de ${formatUsd(cap.capCents)}` : figure;
  const stats = [
    state && !unknown ? (
      <SetupPanelStat
        key="used"
        label="Tope usado"
        value={`${state.percent} %`}
        hint={`Pasó el ${sharePercent(todayDay, data.daysInMonth)} % del mes`}
      >
        <CapBar percent={state.percent} />
      </SetupPanelStat>
    ) : null,
    cap ? null : uncapped?.before,
    spent > 0 ? (
      <SetupPanelStat
        key="projection"
        label="Proyección a fin de mes"
        value={usd(projected)}
        hint={
          state
            ? `${usd(Math.abs(difference))} ${difference >= 0 ? 'menos' : 'más'} que el tope`
            : 'Al ritmo de este mes'
        }
      />
    ) : null,
    state && !unknown ? (
      <SetupPanelStat
        key="left"
        label="Quedan"
        value={usd(remaining)}
        hint={daysLeft > 0 && remaining > 0 ? `Unos ${usd(Math.round(remaining / daysLeft))} por día` : undefined}
      />
    ) : null,
    cap ? null : uncapped?.after,
    extra,
  ].filter(Boolean);

  return (
    <SetupPanel
      id="consumo"
      icon={icon}
      title={title}
      subtitle={`Gastado al ${todayDay} de ${month}`}
      status={cap ? (unknown ? undefined : capStatus(spent, projected, cap)) : noCapStatus}
    >
      {data.unknownCostUses > 0 ? (
        <p className="mt-3 text-sm text-panel-muted">{unknownUses(data.unknownCostUses)}</p>
      ) : null}
      {stats.length > 0 ? <SetupPanelStats>{stats}</SetupPanelStats> : null}
      <div className="mt-5 border-t border-panel-line pt-5">
        <h3 className="mb-3 text-base font-semibold">Gasto por día</h3>
        {spent > 0 ? (
          <UsageChart
            days={monthSeries(data)}
            paceMicro={state ? Math.round(state.capMicro / data.daysInMonth) : undefined}
            todayDay={todayDay}
            monthName={month}
            spentMicro={spent}
            projectedMicro={projected}
          />
        ) : (
          <div className="py-4 text-sm">
            <b>{data.uses > 0 ? 'No hay gasto informado este mes' : 'Todavía no hay consumo este mes'}</b>
            <p className="text-panel-muted">Cuando haya gasto vas a ver acá el de cada día.</p>
          </div>
        )}
      </div>
    </SetupPanel>
  );
}
