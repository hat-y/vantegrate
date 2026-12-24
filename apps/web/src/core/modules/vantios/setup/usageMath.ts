import type { VantiosUsageDto, VantiosUsageModelDto } from '@vantegrate/api-types';

/** The days of a month that had spend, whoever asked for them. */
export type MonthDays = {
  monthStart: string;
  today: string;
  daysInMonth: number;
  byDay: ReadonlyArray<{ day: string; costMicroUsd: number }>;
};

/**
 * Pure math of the Setup usage screens. Money is integer micro-USD end to end (AGENTS.md rule 4):
 * prices are micro-USD per 1M tokens, so tokens × price / 1_000_000 is micro-USD, done in BigInt.
 * Floats only place bars and tick marks on the chart, never an amount.
 */

export const MICRO_PER_CENT = 10_000;
export const microToCents = (micro: number) => Math.round(micro / MICRO_PER_CENT);

const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];
const dayNumber = (isoDay: string) => Number(isoDay.slice(8, 10));

/** `2026-12-01` → `Diciembre 2026`. */
export const monthLabel = (monthStart: string) =>
  `${MONTHS[Number(monthStart.slice(5, 7)) - 1] ?? ''} ${monthStart.slice(0, 4)}`;
/** The lower-case month name: `diciembre`. */
export const monthName = (monthStart: string) => (MONTHS[Number(monthStart.slice(5, 7)) - 1] ?? '').toLowerCase();
/** `2026-12-01` → `enero` (the month after). */
export const nextMonthName = (monthStart: string) =>
  (MONTHS[Number(monthStart.slice(5, 7)) % 12] ?? '').toLowerCase();

export type DayPoint = {
  /** Day of the month, 1-based. */
  day: number;
  micro: number;
  /** True for the days after today: their amount is the projection. */
  projected: boolean;
};

/** Saturday and Sunday of the Buenos Aires day (`Date.UTC`: independent of the browser's time zone). */
const isWeekend = (monthStart: string, day: number) => {
  const dow = new Date(Date.UTC(Number(monthStart.slice(0, 4)), Number(monthStart.slice(5, 7)) - 1, day)).getUTCDay();
  return dow === 0 || dow === 6;
};

/** Days of the window used to learn the pace: the last two weeks, today included. */
const PACE_WINDOW_DAYS = 14;

/**
 * Every day of the month: the real spend up to today and, after it, the projection at the pace of
 * the last two weeks (weekdays and weekends averaged apart; zero days count).
 */
export function monthSeries(usage: MonthDays): DayPoint[] {
  const total = usage.daysInMonth;
  const today = Math.min(Math.max(dayNumber(usage.today), 1), total);
  const real = new Map(usage.byDay.map((d) => [dayNumber(d.day), d.costMicroUsd]));
  const elapsed = Array.from({ length: today }, (_, i) => real.get(i + 1) ?? 0);

  const window = elapsed.slice(-PACE_WINDOW_DAYS).map((micro, i, all) => ({ micro, day: today - all.length + i + 1 }));
  const average = (rows: { micro: number }[]) =>
    rows.length === 0 ? null : Math.round(rows.reduce((sum, r) => sum + r.micro, 0) / rows.length);
  const overall = average(window) ?? 0;
  const weekendPace = average(window.filter((r) => isWeekend(usage.monthStart, r.day))) ?? overall;
  const weekdayPace = average(window.filter((r) => !isWeekend(usage.monthStart, r.day))) ?? overall;

  const series: DayPoint[] = elapsed.map((micro, i) => ({ day: i + 1, micro, projected: false }));
  for (let day = today + 1; day <= total; day += 1) {
    series.push({ day, micro: isWeekend(usage.monthStart, day) ? weekendPace : weekdayPace, projected: true });
  }
  return series;
}

/** Spend of the whole month if the pace holds: what was spent plus the projected days. */
export const projectedMonthMicro = (usage: MonthDays & { monthToDateMicroUsd: number }) =>
  usage.monthToDateMicroUsd + monthSeries(usage).reduce((sum, d) => sum + (d.projected ? d.micro : 0), 0);

/** Cost of `tokensIn`/`tokensOut` at the model's prices (micro-USD per 1M tokens), in micro-USD. */
export function costMicro(tokensIn: number, tokensOut: number, inPrice: number, outPrice: number): number {
  const total = BigInt(Math.round(tokensIn)) * BigInt(inPrice) + BigInt(Math.round(tokensOut)) * BigInt(outPrice);
  return Number(total / BigInt(1_000_000));
}

/** `toDate` scaled from the month so far to the whole month: × projected / spent. */
export function scaleToMonth(toDate: number, spent: number, projected: number): number {
  if (spent <= 0) return 0;
  return Number((BigInt(toDate) * BigInt(projected)) / BigInt(spent));
}

/** This month's ledger row of one model; `undefined` when it was not used. */
export const modelUsage = (usage: VantiosUsageDto, model: string): VantiosUsageModelDto | undefined =>
  usage.byModel.find((m) => m.model === model);

/** Whole percent of the total, rounded down (so the shares never add up to more than 100). */
export const sharePercent = (part: number, total: number) =>
  total <= 0 ? 0 : Number((BigInt(part) * BigInt(100)) / BigInt(total));
