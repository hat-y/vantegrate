import { SafeError, errorText, safeFieldDetail, type ProblemBody } from '@/core/lib/errors/userError';
import type {
  PermissionSet,
  VantiosConversationDetailDto,
  VantiosConversationListDto,
  VantiosConversationMonthAnswerDto,
  VantiosActionDto,
  VantiosAppModelsDto,
  VantiosModelCatalogDto,
  VantiosModelsSettingsDto,
  VantiosProfileContentDto,
  VantiosProfileDiffDto,
  VantiosProfileDto,
  VantiosProfileVersionDto,
  VantiosProfileVersionSummaryDto,
  VantiosPublishResultDto,
  VantiosReviewDto,
  VantiosSettingsDto,
  VantiosUsageDto,
} from '@vantegrate/api-types';

/** An error answer of the Setup BFF: the RFC 9457 problem with its per-field `errors[]`. */
export class AdminApiError extends SafeError {
  readonly status: number;
  readonly code?: string;
  /** Message per JSON pointer (`/displayName`, `/suggestedQuestions/2/text`). */
  readonly fieldErrors: Record<string, string>;
  constructor(message: string, status: number, code?: string, fieldErrors: Record<string, string> = {}) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

const BASE = '/api/setup/vantios';

/** The apps whose Setup chooses its own VantiOS models (S13). */
export type VantiosAppSlug = 'arconte' | 'sellium';
export const appModelsKey = (app: VantiosAppSlug) => ['vantios', 'app-models', app] as const;

export async function parseError(res: Response): Promise<AdminApiError> {
  let body: ProblemBody = {};
  try {
    body = ((await res.json()) ?? {}) as ProblemBody;
  } catch {
    // Not JSON: the status copy is all there is.
  }
  const code = typeof body.code === 'string' ? body.code : undefined;
  const fieldErrors: Record<string, string> = {};
  for (const e of (Array.isArray(body.errors) ? body.errors : []) as { pointer?: string; detail?: string }[]) {
    if (e.pointer && e.detail && !(e.pointer in fieldErrors)) fieldErrors[e.pointer] = safeFieldDetail(e.detail);
  }
  const detail = body.message ?? body.detail ?? body.error;
  return new AdminApiError(errorText({ status: res.status, code, detail }), res.status, code, fieldErrors);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/${path}`, {
    cache: 'no-store',
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

/** Filters of the conversations list: the names of the query string of the API (Spanish). */
export interface ConversationFilters {
  q?: string;
  persona?: string;
  desde?: string;
  hasta?: string;
  app?: string;
  conError?: boolean;
  marcadasNegativo?: boolean;
  orden?: string;
  dir?: 'asc' | 'desc';
  pagina?: number;
  porPagina?: number;
}

export function conversationsQuery(f: ConversationFilters): string {
  const params = new URLSearchParams();
  const set = (key: string, value: string | number | undefined) => {
    if (value !== undefined && value !== '') params.set(key, String(value));
  };
  set('q', f.q?.trim());
  set('persona', f.persona);
  set('desde', f.desde);
  set('hasta', f.hasta);
  set('app', f.app);
  if (f.conError) params.set('con_error', 'true');
  if (f.marcadasNegativo) params.set('marcadas_negativo', 'true');
  set('orden', f.orden);
  set('dir', f.dir);
  set('pagina', f.pagina);
  set('por_pagina', f.porPagina);
  const text = params.toString();
  return text ? `?${text}` : '';
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const vantiosAdmin = {
  getSettings: () => request<VantiosSettingsDto>('settings'),
  /** The server requires `userMonthlyCapCents` and `monthlyBudgetCents`; `null` is "no cap" (an absent key would be refused). */
  putSettings: (dto: VantiosSettingsDto) =>
    request<VantiosSettingsDto>(
      'settings',
      send('PUT', {
        ...dto,
        monthlyBudgetCents: dto.monthlyBudgetCents ?? null,
        userMonthlyCapCents: dto.userMonthlyCapCents ?? null,
      }),
    ),
  getModels: () => request<VantiosModelCatalogDto>('models'),
  /** Needs the grant `tool.vantios-models:execute` (S26). */
  getModelsSettings: () => request<VantiosModelsSettingsDto>('models-settings'),
  putModelsSettings: (dto: VantiosModelsSettingsDto) =>
    request<VantiosModelsSettingsDto>('models-settings', send('PUT', dto)),
  /** Models VantiOS uses in one app (S13); needs the grant `tool.vantios-models:execute`. */
  getAppModels: (app: VantiosAppSlug) => request<VantiosAppModelsDto>(`apps/${app}/models`),
  putAppModels: (app: VantiosAppSlug, dto: VantiosModelsSettingsDto) =>
    request<VantiosAppModelsDto>(`apps/${app}/models`, send('PUT', dto)),
  /** Back to the general models. */
  deleteAppModels: (app: VantiosAppSlug) => request<VantiosAppModelsDto>(`apps/${app}/models`, send('DELETE')),
  getActions: () => request<VantiosActionDto[]>('actions'),
  /** Needs the grant `tool.vantios-conversations:execute` (S27). */
  listConversations: (filters: ConversationFilters) =>
    request<VantiosConversationListDto>(`conversations${conversationsQuery(filters)}`),
  /** This month's conversations, without the list; the same grant. */
  getConversationMonth: () => request<VantiosConversationMonthAnswerDto>('conversations/month'),
  /** Opening a conversation is audited by the server (who, which thread). */
  getConversation: (id: string) =>
    request<VantiosConversationDetailDto>(`conversations/${encodeURIComponent(id)}`),
  /** The conversation as plain text for an analysis agent (S30); audited as an export. */
  exportConversation: async (id: string): Promise<string> => {
    const res = await fetch(`${BASE}/conversations/${encodeURIComponent(id)}/export`, { cache: 'no-store' });
    if (!res.ok) throw await parseError(res);
    return res.text();
  },
  getUsage: () => request<VantiosUsageDto>('usage'),
  getProfile: () => request<VantiosProfileDto>('profile'),
  putDraft: (content: VantiosProfileContentDto) =>
    request<VantiosProfileVersionDto>('draft', send('PUT', content)),
  getDraftDiff: () => request<VantiosProfileDiffDto>('draft/diff'),
  review: () => request<VantiosReviewDto>('draft/review', send('POST')),
  publish: () => request<VantiosPublishResultDto>('publish', send('POST')),
  listVersions: () => request<VantiosProfileVersionSummaryDto[]>('versions'),
  getVersion: (n: number) => request<VantiosProfileVersionDto>(`versions/${n}`),
  restore: (n: number) => request<VantiosProfileVersionDto>(`versions/${n}/restore`, send('POST')),
  /** Sets the playground can answer as (the same list the permission sets page uses). */
  listPermissionSets: async (): Promise<PermissionSet[]> => {
    const res = await fetch('/api/setup/permission-sets', { cache: 'no-store' });
    if (!res.ok) throw await parseError(res);
    const body = (await res.json()) as PermissionSet[] | { permissionSets?: PermissionSet[]; sets?: PermissionSet[] };
    return Array.isArray(body) ? body : (body.permissionSets ?? body.sets ?? []);
  },
};

export const SETTINGS_KEY = ['setup', 'vantios', 'settings'] as const;
export const MODELS_KEY = ['setup', 'vantios', 'models'] as const;
export const MODELS_SETTINGS_KEY = ['setup', 'vantios', 'models-settings'] as const;
export const CONVERSATIONS_KEY = ['setup', 'vantios', 'conversations'] as const;
/** The month's conversations, read once by both summaries. */
export const conversationMonthQuery = {
  queryKey: [...CONVERSATIONS_KEY, 'month'] as const,
  queryFn: () => vantiosAdmin.getConversationMonth(),
};
export const ACTIONS_KEY = ['setup', 'vantios', 'actions'] as const;
export const USAGE_KEY = ['setup', 'vantios', 'usage'] as const;
export const PROFILE_KEY = ['setup', 'vantios', 'profile'] as const;
export const VERSIONS_KEY = ['setup', 'vantios', 'versions'] as const;
export const REVIEW_KEY = ['setup', 'vantios', 'review'] as const;
