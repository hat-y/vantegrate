import type { CurrencySettingDto } from '@vantegrate/api-types';

/** Currencies a tenant can choose as default (the backend refuses anything else). */
export const TENANT_CURRENCIES = ['ARS', 'USD'] as const;
export type TenantCurrency = (typeof TENANT_CURRENCIES)[number];

export const CURRENCY_LABELS: Record<TenantCurrency, string> = {
  ARS: 'Peso argentino (ARS)',
  USD: 'Dólar estadounidense (USD)',
};

export const CURRENCY_QUERY_KEY = ['setup', 'settings', 'currency'] as const;

export class CurrencyApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'CurrencyApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseError(res: Response): Promise<CurrencyApiError> {
  let message = `Error ${res.status}`;
  let code: string | undefined;
  try {
    const body = (await res.json()) as {
      error?: string;
      message?: string;
      code?: string;
    };
    code = body.code;
    message = body.message ?? body.error ?? message;
  } catch {
    // non-JSON body: keep the generic message
  }
  return new CurrencyApiError(message, res.status, code);
}

const URL_CURRENCY = '/api/setup/settings/currency';

export async function fetchDefaultCurrency(): Promise<CurrencySettingDto> {
  const res = await fetch(URL_CURRENCY, { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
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
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CurrencySettingDto;
}
