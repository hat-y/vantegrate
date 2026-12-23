import { SafeError } from '@/core/lib/errors/userError';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  VantiosRefreshArtifactRequest,
  VantiosSaveArtifactRequest,
  VantiosSavedArtifactDto,
  VantiosSavedArtifactKind,
  VantiosSavedArtifactListDto,
  VantiosVisualQuerySpecDto,
  VantiosVisualReportDto,
  VantiosVisualStatsQueryRequest,
} from '@vantegrate/api-types';

/** Client-side helpers and React Query hooks for VantiOS saved artifacts (0 LLM tokens). */

export const SAVED_ARTIFACTS_KEY = ['vantios', 'saved-artifacts'] as const;

/** Escapes HTML metacharacters before interpolating untrusted strings into ECharts tooltips. */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function reportSavedKey(report: VantiosVisualReportDto): string {
  return `${report.appSlug}:${report.refreshQuery.groupBy}:${report.periodLabel}:${report.title}`;
}

export async function listSavedArtifacts(opts?: {
  kind?: string;
  app?: string;
  signal?: AbortSignal;
}): Promise<VantiosSavedArtifactDto[]> {
  const params = new URLSearchParams();
  if (opts?.kind && opts.kind !== 'all') params.set('kind', opts.kind);
  if (opts?.app && opts.app !== 'all') params.set('app', opts.app);
  const qs = params.toString();
  const res = await fetch(`/api/ai/saved${qs ? `?${qs}` : ''}`, { signal: opts?.signal });
  if (!res.ok) throw new SafeError('No pudimos cargar tus elementos guardados.');
  const data = (await res.json()) as VantiosSavedArtifactListDto;
  return data.items ?? [];
}

export async function saveVisualReportArtifact(
  report: VantiosVisualReportDto,
  context?: { threadId?: string | null; messageId?: string },
): Promise<VantiosSavedArtifactDto> {
  const body: VantiosSaveArtifactRequest = {
    kind: 'visual_report' as VantiosSavedArtifactKind,
    appSlug: report.appSlug,
    title: report.title,
    visualReport: report,
    ...(context?.threadId ? { sourceThreadId: context.threadId } : {}),
    ...(context?.messageId ? { sourceMessageId: context.messageId } : {}),
  };
  const res = await fetch('/api/ai/saved', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new SafeError('No se pudo guardar el reporte.');
  return (await res.json()) as VantiosSavedArtifactDto;
}

export async function deleteSavedArtifact(id: string): Promise<void> {
  const res = await fetch(`/api/ai/saved/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new SafeError('No se pudo quitar el elemento.');
}

export async function refreshSavedArtifact(
  id: string,
  overrides?: VantiosRefreshArtifactRequest,
): Promise<VantiosSavedArtifactDto> {
  const res = await fetch(`/api/ai/saved/${encodeURIComponent(id)}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(overrides ?? {}),
  });
  if (!res.ok) throw new SafeError('No pudimos actualizar los datos.');
  return (await res.json()) as VantiosSavedArtifactDto;
}

export async function queryVisualReport(
  query: VantiosVisualQuerySpecDto,
  title?: string,
  signal?: AbortSignal,
): Promise<VantiosVisualReportDto> {
  const body: VantiosVisualStatsQueryRequest = { query, ...(title ? { title } : {}) };
  const res = await fetch('/api/ai/visual-stats/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new SafeError('No pudimos actualizar el período.');
  return (await res.json()) as VantiosVisualReportDto;
}

export function prefetchSavedArtifacts(queryClient: QueryClient): Promise<void> {
  return queryClient.prefetchQuery({
    queryKey: SAVED_ARTIFACTS_KEY,
    queryFn: ({ signal }) => listSavedArtifacts({ signal }),
    staleTime: 30_000,
  });
}

export function useSavedArtifactsQuery({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: SAVED_ARTIFACTS_KEY,
    queryFn: ({ signal }) => listSavedArtifacts({ signal }),
    enabled,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: false,
  });
}

export interface SaveVisualReportVariables {
  report: VantiosVisualReportDto;
  threadId?: string | null;
  messageId?: string;
}

export function useSaveVisualReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ report, threadId, messageId }: SaveVisualReportVariables) =>
      saveVisualReportArtifact(report, { threadId, messageId }),
    onMutate: async ({ report, threadId, messageId }) => {
      await queryClient.cancelQueries({ queryKey: SAVED_ARTIFACTS_KEY });
      const previous = queryClient.getQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY);
      const targetKey = reportSavedKey(report);
      const nowIso = new Date().toISOString();
      const optimisticId = `optimistic-${report.id}`;
      const optimistic: VantiosSavedArtifactDto = {
        id: optimisticId,
        kind: 'visual_report' as VantiosSavedArtifactKind,
        appSlug: report.appSlug,
        title: report.title,
        visualReport: report,
        ...(threadId ? { sourceThreadId: threadId } : {}),
        ...(messageId ? { sourceMessageId: messageId } : {}),
        refreshedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      queryClient.setQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY, (old) => {
        const list = old ?? [];
        if (list.some((it) => it.visualReport && reportSavedKey(it.visualReport) === targetKey)) {
          return list;
        }
        return [optimistic, ...list];
      });
      return { previous, optimisticId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous !== undefined) {
        queryClient.setQueryData(SAVED_ARTIFACTS_KEY, ctx.previous);
      } else {
        queryClient.removeQueries({ queryKey: SAVED_ARTIFACTS_KEY });
      }
    },
    onSuccess: (saved, _vars, ctx) => {
      queryClient.setQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY, (old) => {
        const list = old ?? [];
        const withoutOptimistic = list.filter(
          (it) => it.id !== ctx?.optimisticId && it.id !== saved.id,
        );
        return [saved, ...withoutOptimistic];
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: SAVED_ARTIFACTS_KEY });
    },
  });
}

export function useDeleteSavedArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteSavedArtifact(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: SAVED_ARTIFACTS_KEY });
      const previous = queryClient.getQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY);
      queryClient.setQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY, (old) =>
        (old ?? []).filter((item) => item.id !== id),
      );
      return { previous };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous !== undefined) {
        queryClient.setQueryData(SAVED_ARTIFACTS_KEY, ctx.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: SAVED_ARTIFACTS_KEY });
    },
  });
}

export function useRefreshSavedArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => refreshSavedArtifact(id),
    onSuccess: (updated) => {
      queryClient.setQueryData<VantiosSavedArtifactDto[]>(SAVED_ARTIFACTS_KEY, (old) =>
        (old ?? []).map((item) => (item.id === updated.id ? updated : item)),
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: SAVED_ARTIFACTS_KEY });
    },
  });
}

export function appDisplayName(slug: string): string {
  switch (slug.toLowerCase()) {
    case 'arconte':
      return 'Arconte';
    case 'sellium':
      return 'Sellium';
    default:
      return slug;
  }
}

export function formatMoneyEs(raw: string | number, currency: string): string {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return String(raw);
  const rounded = Math.round(num);
  const hasDecimals = Math.abs(num - rounded) >= 0.005;
  const formatted = num.toLocaleString('es-AR', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  });
  return currency === 'ARS' || currency === '$' ? `$ ${formatted}` : `${currency} ${formatted}`;
}

export function formatCompactMoney(raw: string | number, currency: string): string {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return String(raw);
  const prefix = currency === 'ARS' || currency === '$' ? '$ ' : `${currency} `;
  const abs = Math.abs(num);
  if (abs >= 1_000_000) {
    return `${prefix}${(num / 1_000_000).toFixed(1).replace('.', ',')}M`;
  }
  if (abs >= 1_000) {
    return `${prefix}${Math.round(num / 1_000)}k`;
  }
  return `${prefix}${Math.round(num)}`;
}

/** A report grouped by currency: each row is in its own, and rows are never added. */
export const splitByCurrency = (report: VantiosVisualReportDto): boolean =>
  report.refreshQuery?.groupBy === 'currency';

export const rowCurrency = (report: VantiosVisualReportDto, name: string | undefined): string =>
  splitByCurrency(report) && name ? name : report.currency;

export function formatSharePercent(raw: string): string {
  return `${raw.replace('.', ',')} %`;
}

export function reportToCsv(report: VantiosVisualReportDto): string {
  const escape = (val: string) => {
    const safe = /^[=+\-@]/.test(val) ? `'${val}` : val;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const unit = splitByCurrency(report) ? '' : report.currency;
  const header = `${report.breakdownLabel},Operaciones,ParticipacionPct,Promedio${unit},Total${unit}`;
  const rows = report.breakdown.map((row) =>
    [escape(row.name), String(row.count), row.sharePercent, row.average, row.total].join(','),
  );
  return [header, ...rows].join('\n');
}
