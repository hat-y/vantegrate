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

/** Client-side helpers for VantiOS saved artifacts and on-demand visual report queries (0 LLM tokens). */

export async function listSavedArtifacts(opts?: {
  kind?: string;
  app?: string;
}): Promise<VantiosSavedArtifactDto[]> {
  const params = new URLSearchParams();
  if (opts?.kind && opts.kind !== 'all') params.set('kind', opts.kind);
  if (opts?.app && opts.app !== 'all') params.set('app', opts.app);
  const qs = params.toString();
  const res = await fetch(`/api/ai/saved${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error('No pudimos cargar tus elementos guardados.');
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
  if (!res.ok) throw new Error('No se pudo guardar el reporte.');
  return (await res.json()) as VantiosSavedArtifactDto;
}

export async function deleteSavedArtifact(id: string): Promise<void> {
  const res = await fetch(`/api/ai/saved/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error('No se pudo quitar el elemento.');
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
  if (!res.ok) throw new Error('No pudimos actualizar los datos.');
  return (await res.json()) as VantiosSavedArtifactDto;
}

export async function queryVisualReport(
  query: VantiosVisualQuerySpecDto,
  title?: string,
): Promise<VantiosVisualReportDto> {
  const body: VantiosVisualStatsQueryRequest = { query, ...(title ? { title } : {}) };
  const res = await fetch('/api/ai/visual-stats/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('No pudimos actualizar el período.');
  return (await res.json()) as VantiosVisualReportDto;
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

export function formatSharePercent(raw: string): string {
  return `${raw.replace('.', ',')} %`;
}

export function reportToCsv(report: VantiosVisualReportDto): string {
  const escape = (val: string) => {
    const safe = /^[=+\-@]/.test(val) ? `'${val}` : val;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = `${report.breakdownLabel},Operaciones,ParticipacionPct,Promedio${report.currency},Total${report.currency}`;
  const rows = report.breakdown.map((row) =>
    [escape(row.name), String(row.count), row.sharePercent, row.average, row.total].join(','),
  );
  return [header, ...rows].join('\n');
}
