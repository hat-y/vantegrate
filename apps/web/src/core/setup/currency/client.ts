import type { CurrencySettingDto } from '@vantegrate/api-types';
import { BackendError, parseProblem, type ProblemBody } from '@/core/lib/errors/userError';

/** Currencies a tenant can choose as default (the backend refuses anything else). */
export const TENANT_CURRENCIES = ['ARS', 'USD'] as const;
export type TenantCurrency = (typeof TENANT_CURRENCIES)[number];

export const CURRENCY_LABELS: Record<TenantCurrency, string> = {
  ARS: 'Peso argentino (ARS)',
  USD: 'Dólar estadounidense (USD)',
};

export const CURRENCY_QUERY_KEY = ['setup', 'settings', 'currency'] as const;

export class CurrencyApiError extends BackendError {
  constructor(status: number, body: ProblemBody | null, fallback: string) {
    super(status, body, fallback);
    this.name = 'CurrencyApiError';
  }
}

async function parseError(res: Response, fallback: string): Promise<CurrencyApiError> {
  return new CurrencyApiError(res.status, parseProblem(await res.text().catch(() => '')), fallback);
}

const URL_CURRENCY = '/api/setup/settings/currency';

export async function fetchDefaultCurrency(): Promise<CurrencySettingDto> {
  const res = await fetch(URL_CURRENCY, { cache: 'no-store' });
  if (!res.ok) throw await parseError(res, 'No se pudo cargar la moneda.');
  return (await res.json()) as CurrencySettingDto;
}

export async function updateDefaultCurrency(
  currency: TenantCurrency,
): Promise<CurrencySettingDto> {
  const res = await fetch(URL_CURRENCY, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currency }),
  });
  if (!res.ok) throw await parseError(res, 'No se pudo guardar la moneda. Intentá de nuevo.');
  return (await res.json()) as CurrencySettingDto;
}
