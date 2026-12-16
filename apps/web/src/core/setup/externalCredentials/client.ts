import type {
  ExternalCredentialDto,
  ExternalCredentialRequest,
  ExternalCredentialsDto,
} from '@vantegrate/api-types';

export const EXTERNAL_CREDENTIALS_QUERY_KEY = ['setup', 'external-credentials'] as const;

export type ExternalCredentialAuthType = 'bearer' | 'header' | 'basic';

const URL_BASE = '/api/setup/external-credentials';

export class ExternalCredentialsApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ExternalCredentialsApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Spanish copy of a failed write, chosen by the problem code and status. The server's raw detail
 * is never echoed verbatim in case it contains user-supplied input.
 */
export function credentialErrorMessage(err: unknown): string {
  const status = err instanceof ExternalCredentialsApiError ? err.status : 0;
  const code = err instanceof ExternalCredentialsApiError ? err.code : undefined;
  if (code === 'CREDENTIAL_INVALID') return 'OpenRouter rechazó esa clave. Revisala y probá de nuevo.';
  if (code === 'CREDENTIALS_NOT_CONFIGURED') {
    return 'Este servidor todavía no tiene habilitado el cifrado de credenciales.';
  }
  if (status === 403) return 'No tenés permiso para administrar credenciales externas.';
  if (status === 400 || status === 422) return 'Revisá los datos ingresados: algún campo no tiene un formato válido.';
  if (status === 401) return 'Tu sesión venció. Iniciá sesión de nuevo.';
  if (status === 404) return 'Esa credencial no está disponible.';
  if (status === 502 || status === 504) {
    return 'No se pudo verificar la clave con OpenRouter. Intentá de nuevo.';
  }
  return 'No se pudo completar la acción. Intentá de nuevo.';
}

async function failure(res: Response): Promise<ExternalCredentialsApiError> {
  let code: string | undefined;
  try {
    const body = (await res.json()) as { code?: unknown };
    if (typeof body.code === 'string') code = body.code;
  } catch {
    // non-JSON body
  }
  return new ExternalCredentialsApiError(`Error ${res.status}`, res.status, code);
}

export async function fetchExternalCredentials(): Promise<ExternalCredentialDto[]> {
  const res = await fetch(URL_BASE, { cache: 'no-store' });
  if (!res.ok) throw await failure(res);
  return ((await res.json()) as ExternalCredentialsDto).credentials;
}

export async function saveExternalCredential(
  provider: string,
  input: ExternalCredentialRequest,
): Promise<ExternalCredentialDto> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(provider)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as ExternalCredentialDto;
}

export async function removeExternalCredential(provider: string): Promise<ExternalCredentialDto> {
  const res = await fetch(`${URL_BASE}/${encodeURIComponent(provider)}`, { method: 'DELETE' });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as ExternalCredentialDto;
}
