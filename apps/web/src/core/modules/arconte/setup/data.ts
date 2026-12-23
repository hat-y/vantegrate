'use client';

import { arconteInsightsKey } from '@/core/setup/queryKeys';
import { useSource } from '@/core/setup/components/home/source';
import { arconteDocuments } from '../lib/client';
import { SOURCE_LONG_LABEL, type ArconteInsights, type DocumentSource } from '../lib/contract';

/** The window of every figure of Setup → Arconte. */
export const DAYS = 30;

export const useInsights = () =>
  useSource(arconteInsightsKey(DAYS), () => arconteDocuments.insights(DAYS));

export const useLatest = (alertsOnly: boolean) =>
  useSource(['setup', 'arconte', 'latest', alertsOnly], () =>
    arconteDocuments.list({ days: DAYS, pageSize: 3, sort: 'createdAt:desc', alertsOnly }),
  );

export const channelName = (source: string) => SOURCE_LONG_LABEL[source as DocumentSource] ?? source;

export const sourceBars = (insights: ArconteInsights) =>
  insights.bySource.map((slice) => ({
    key: slice.key,
    label: channelName(slice.key),
    value: slice.total,
    amount: String(slice.total),
  }));

const TIME = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The hour for today, «Ayer», or day and month. */
export function arrivedAt(iso: string): string {
  const at = new Date(iso);
  const day = (d: Date) => d.toDateString();
  if (day(at) === day(new Date())) return TIME.format(at);
  if (day(at) === day(new Date(Date.now() - 86_400_000))) return 'Ayer';
  return `${String(at.getDate()).padStart(2, '0')}/${String(at.getMonth() + 1).padStart(2, '0')}`;
}
