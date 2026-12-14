import type {
  PermissionSet,
  VantiosActionDto,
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
export class AdminApiError extends Error {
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

export async function parseError(res: Response): Promise<AdminApiError> {
  let message = `Error ${res.status}`;
  let code: string | undefined;
  const fieldErrors: Record<string, string> = {};
  try {
    const body = (await res.json()) as {
      message?: string;
      detail?: string;
      error?: string;
      code?: string;
      errors?: { pointer?: string; detail?: string }[];
    };
    code = body.code;
    message = body.message ?? body.detail ?? body.error ?? message;
    for (const e of body.errors ?? []) {
      if (e.pointer && e.detail && !(e.pointer in fieldErrors)) fieldErrors[e.pointer] = e.detail;
    }
  } catch {
    // Not JSON: keep the generic message.
  }
  return new AdminApiError(message, res.status, code, fieldErrors);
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

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const vantiosAdmin = {
  getSettings: () => request<VantiosSettingsDto>('settings'),
  /** The server requires `userMonthlyCapCents`; `null` is "no cap" (an absent key would be refused). */
  putSettings: (dto: VantiosSettingsDto) =>
    request<VantiosSettingsDto>('settings', send('PUT', { ...dto, userMonthlyCapCents: dto.userMonthlyCapCents ?? null })),
  getModels: () => request<VantiosModelCatalogDto>('models'),
  /** Needs the platform-only grant `tool.vantios-models:execute` (S26). */
  getModelsSettings: () => request<VantiosModelsSettingsDto>('models-settings'),
  putModelsSettings: (dto: VantiosModelsSettingsDto) =>
    request<VantiosModelsSettingsDto>('models-settings', send('PUT', dto)),
  getActions: () => request<VantiosActionDto[]>('actions'),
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
export const ACTIONS_KEY = ['setup', 'vantios', 'actions'] as const;
export const USAGE_KEY = ['setup', 'vantios', 'usage'] as const;
export const PROFILE_KEY = ['setup', 'vantios', 'profile'] as const;
export const VERSIONS_KEY = ['setup', 'vantios', 'versions'] as const;
export const PERMISSION_SETS_KEY = ['setup', 'vantios', 'permission-sets'] as const;
