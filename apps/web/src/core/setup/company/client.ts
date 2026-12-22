import type { CompanyProfileDto, UpdateCompanyProfileRequest } from '@vantegrate/api-types';
import { SafeError, errorText, safeFieldDetail, type ProblemBody } from '@/core/lib/errors/userError';
import { buildBrandLogoUrl } from '@/core/auth/clientBrand';

export const COMPANY_PROFILE_QUERY_KEY = ['setup', 'settings', 'company'] as const;

export const COMPANY_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const COMPANY_LOGO_ACCEPT = 'image/png,image/jpeg,image/webp';
export const COMPANY_LOGO_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface TimezoneOption {
  value: string;
  label: string;
}

export const COMPANY_TIMEZONES: readonly TimezoneOption[] = [
  { value: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires, Argentina (UTC-3)' },
  { value: 'America/Argentina/Cordoba', label: 'Córdoba, Argentina (UTC-3)' },
  { value: 'America/Argentina/Mendoza', label: 'Mendoza, Argentina (UTC-3)' },
  { value: 'America/Montevideo', label: 'Montevideo, Uruguay (UTC-3)' },
  { value: 'America/Santiago', label: 'Santiago, Chile (UTC-4 / UTC-3)' },
  { value: 'America/Sao_Paulo', label: 'San Pablo, Brasil (UTC-3)' },
  { value: 'America/Asuncion', label: 'Asunción, Paraguay (UTC-3)' },
  { value: 'America/Lima', label: 'Lima, Perú (UTC-5)' },
  { value: 'America/Bogota', label: 'Bogotá, Colombia (UTC-5)' },
  { value: 'America/Mexico_City', label: 'Ciudad de México, México (UTC-6)' },
  { value: 'Europe/Madrid', label: 'Madrid, España (UTC+1 / UTC+2)' },
  { value: 'UTC', label: 'UTC (Tiempo universal coordinado)' },
];

export class CompanyApiError extends SafeError {
  readonly status: number;
  readonly code?: string;
  readonly fieldErrors: Record<string, string>;

  constructor(
    message: string,
    status: number,
    code?: string,
    fieldErrors: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'CompanyApiError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

async function parseError(res: Response): Promise<CompanyApiError> {
  let body: ProblemBody = {};
  try {
    body = ((await res.json()) ?? {}) as ProblemBody;
  } catch {
    // Non-JSON body: the status copy is all there is.
  }
  const code = typeof body.code === 'string' ? body.code : undefined;
  const fieldErrors: Record<string, string> = {};
  if (Array.isArray(body.errors)) {
    for (const item of body.errors as Array<{ pointer?: string; detail?: string }>) {
      if (item.pointer && item.detail) {
        const key = item.pointer.replace(/^\//, '');
        if (key && !fieldErrors[key]) fieldErrors[key] = safeFieldDetail(item.detail);
      }
    }
  }
  const detail = body.detail ?? body.message ?? body.error;
  return new CompanyApiError(
    errorText({ status: res.status, code, detail }),
    res.status,
    code,
    fieldErrors,
  );
}

const URL_COMPANY = '/api/setup/settings/company';
const URL_LOGO = '/api/setup/settings/company/logo';

export function companyLogoSrc(profile: Pick<CompanyProfileDto, 'hasLogo' | 'logoVersion'>): string | null {
  return profile.hasLogo ? buildBrandLogoUrl(profile.logoVersion) : null;
}

export async function fetchCompanyProfile(): Promise<CompanyProfileDto> {
  const res = await fetch(URL_COMPANY, { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CompanyProfileDto;
}

export async function updateCompanyProfile(
  payload: UpdateCompanyProfileRequest,
): Promise<CompanyProfileDto> {
  const res = await fetch(URL_COMPANY, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CompanyProfileDto;
}

export async function uploadCompanyLogo(file: File): Promise<CompanyProfileDto> {
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(URL_LOGO, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CompanyProfileDto;
}

export async function deleteCompanyLogo(): Promise<CompanyProfileDto> {
  const res = await fetch(URL_LOGO, { method: 'DELETE' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CompanyProfileDto;
}
