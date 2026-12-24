'use client';

import React from 'react';
import { DailyChart } from '@/core/components/ui/DailyChart';
import { formatUsd } from './money';
import { microToCents, type DayPoint } from './usageMath';

const usd = (micro: number) => formatUsd(microToCents(micro));

/**
 * Daily spend of the month on the navy panel. Axis figures are whole dollars for placement only;
 * every amount a person reads comes from integer micro-USD.
 */
export function UsageChart({
  days,
  paceMicro,
  todayDay,
  monthName,
  spentMicro,
  projectedMicro,
}: {
  days: DayPoint[];
  /** The cap divided by the days of the month: the line bars are read against. Absent without a cap. */
  paceMicro?: number;
  todayDay: number;
  monthName: string;
  spentMicro: number;
  projectedMicro: number;
}) {
  return (
    <DailyChart
      tone="panel"
      days={days.map((d) => ({ day: d.day, value: d.micro, projected: d.projected }))}
      today={todayDay}
      pace={paceMicro === undefined ? undefined : { value: paceMicro, label: `Ritmo del tope: ${usd(paceMicro)} por día` }}
      unit={1_000_000}
      unitLabel="US$"
      formatValue={usd}
      formatDay={(day) => `${day} de ${monthName}`}
      title={`Gasto diario de ${monthName}: ${usd(spentMicro)} hasta el día ${todayDay} y ${usd(
        projectedMicro,
      )} proyectados a fin de mes${paceMicro === undefined ? '' : `, con un ritmo del tope de ${usd(paceMicro)} por día`}.`}
      caption={`Gasto por día, ${monthName}`}
      valueHeader="Gasto"
    />
  );
}
