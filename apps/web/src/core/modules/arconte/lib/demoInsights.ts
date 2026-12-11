/**
 * Stand-in for Estadísticas when the tenant has no documents yet (or the insights API fails).
 * Same meat suppliers as the purchase-price fixture, so Actividad and Precios de compra tell one
 * story. A period that already has documents keeps the API figures.
 */

import type { ArconteInsights, ArconteInsightsSlice } from './contract';
import { SUPPLIERS } from './purchasePrices';

const AS_OF_UTC = Date.UTC(2026, 11, 10);
const DAY_MS = 86_400_000;
/** Documents per day, oldest first. Long enough that 30, 60 and 90 days do not repeat a motif. */
const DAILY = [
  2, 5, 3, 7, 4, 6, 8, 11, 9, 14, 6, 3, 5, 8, 4, 7, 2, 9, 12, 5, 8, 3, 6, 10, 7, 13, 9, 15, 8, 9, 4, 7, 3, 8, 5,
  11, 6, 2, 9, 14, 7, 4, 10, 6, 8, 3, 12, 5, 9, 7, 2, 8, 11, 4, 6, 13, 5, 9, 3, 10, 6, 8, 4, 12, 7, 5, 9, 3, 11, 8,
  6, 14, 4, 7, 10, 5, 8, 2, 9, 13, 6, 4, 11, 7, 5, 9, 8, 3, 12, 6,
];

const STATUS_WEIGHTS: { key: string; weight: number }[] = [
  { key: 'processing', weight: 6 },
  { key: 'review', weight: 17 },
  { key: 'validated', weight: 23 },
  { key: 'approved', weight: 118 },
  { key: 'exported', weight: 41 },
  { key: 'error', weight: 9 },
];

const SOURCE_WEIGHTS: { key: string; weight: number }[] = [
  { key: 'upload', weight: 96 },
  { key: 'whatsapp', weight: 71 },
  { key: 'email', weight: 47 },
];

interface SupplierStory {
  key: string;
  docs: number;
  amount: number;
}

const L = SUPPLIERS.litoral.name;
const P = SUPPLIERS.pampeanas.name;
const A = SUPPLIERS.austral.name;
const V = SUPPLIERS.avicola.name;
const N = SUPPLIERS.norte.name;
const O = SUPPLIERS.oeste.name;

const STORIES: Record<number, SupplierStory[]> = {
  30: [
    { key: L, docs: 38, amount: 14_280_450 },
    { key: P, docs: 27, amount: 9_865_120 },
    { key: A, docs: 22, amount: 8_120_400 },
    { key: V, docs: 18, amount: 5_340_800 },
  ],
  60: [
    { key: L, docs: 68, amount: 24_800_000 },
    { key: P, docs: 48, amount: 17_200_000 },
    { key: A, docs: 36, amount: 14_100_000 },
    { key: V, docs: 30, amount: 9_200_000 },
  ],
  90: [
    { key: L, docs: 96, amount: 36_400_000 },
    { key: P, docs: 70, amount: 25_600_000 },
    { key: A, docs: 52, amount: 20_150_000 },
    { key: N, docs: 24, amount: 9_800_000 },
    { key: V, docs: 41, amount: 12_400_000 },
  ],
  365: [
    { key: L, docs: 210, amount: 86_500_000 },
    { key: P, docs: 164, amount: 61_200_000 },
    { key: A, docs: 120, amount: 48_750_000 },
    { key: O, docs: 40, amount: 18_600_000 },
    { key: N, docs: 55, amount: 22_300_000 },
    { key: V, docs: 98, amount: 27_900_000 },
  ],
};

function parts(total: number, weights: { key: string; weight: number }[]): ArconteInsightsSlice[] {
  const sum = weights.reduce((acc, item) => acc + item.weight, 0);
  const raw = weights.map((item) => Math.floor((total * item.weight) / sum));
  let left = total - raw.reduce((acc, n) => acc + n, 0);
  for (let i = 0; left > 0; i += 1) {
    raw[i % raw.length] += 1;
    left -= 1;
  }
  return weights.map((item, i) => ({ key: item.key, total: raw[i] }));
}

function money(n: number): string {
  return n.toFixed(2);
}

function oneDecimal(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function buckets(count: number, weekly: boolean): ArconteInsightsSlice[] {
  const step = weekly ? 7 : 1;
  const scale = weekly ? 4 : 1;
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(AS_OF_UTC - (count - 1 - i) * step * DAY_MS);
    const y = day.getUTCFullYear();
    const m = String(day.getUTCMonth() + 1).padStart(2, '0');
    const d = String(day.getUTCDate()).padStart(2, '0');
    return { key: `${y}-${m}-${d}`, total: DAILY[i % DAILY.length] * scale };
  });
}

/** Demo figures for 30, 60, 90 or 365 days. Other values use the 30-day story. */
export function demoInsights(days: number): ArconteInsights {
  const weekly = days >= 365;
  const count = days >= 365 ? 52 : days === 60 ? 60 : days === 90 ? 90 : 30;
  const series = buckets(count, weekly);
  const received = series.reduce((sum, slice) => sum + slice.total, 0);
  const byStatus = parts(received, STATUS_WEIGHTS);
  const bySource = parts(received, SOURCE_WEIGHTS);
  const status = (key: string) => byStatus.find((slice) => slice.key === key)?.total ?? 0;
  const read = status('review') + status('validated') + status('approved') + status('exported');
  const waiting = status('review') + status('validated');
  const untouched = Math.min(status('approved') + status('exported'), Math.round(read * 0.76));
  const story = STORIES[days] ?? STORIES[30];
  const amount = story.reduce((sum, row) => sum + row.amount, 0);
  const approvedDocs = status('approved') + status('exported');

  return {
    days: days === 60 || days === 90 || days >= 365 ? days : 30,
    granularity: weekly ? 'week' : 'day',
    received,
    read,
    untouched,
    waiting,
    failed: status('error'),
    withAlerts: Math.max(1, Math.round(received * 0.13)),
    averageSeconds: days >= 365 ? '9.8' : '11.4',
    manualMinutes: 5,
    hoursSaved: oneDecimal((untouched * 5) / 60),
    amountProcessed: money(amount),
    amountCurrency: 'ARS',
    totals: [{ key: 'ARS', total: approvedDocs, amount: money(amount) }],
    series,
    topSuppliers: story.map((row) => ({
      key: row.key,
      total: row.docs,
      amount: money(row.amount),
      currency: 'ARS',
    })),
    byStatus,
    bySource,
  };
}
