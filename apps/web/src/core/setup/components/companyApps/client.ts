import { SafeError, errorText, parseProblem } from '@/core/lib/errors/userError';
import type { AdminNavigationDto } from '@vantegrate/api-types';

/** `/api/setup/navigation/**`, the BFF of the apps and tabs of the company menu. */

const NAV_URL = '/api/setup/navigation';
export const NAVIGATION_QUERY_KEY = ['setup', 'navigation'] as const;

// ---- Errors (Spanish; the backend detail is English) -------------------------------------------

const CODE_MESSAGES: Record<string, string> = {
  DUPLICATE_APP: 'Ya existe una app con ese identificador.',
  DUPLICATE_TAB: 'Ya existe una pestaña con ese identificador en esta app.',
  APP_NOT_FOUND: 'La app ya no existe. Se recargó la lista.',
  TAB_NOT_FOUND: 'La pestaña ya no existe. Se recargó la lista.',
  INVALID_OBJECT: 'El objeto no existe o está desactivado.',
  INVALID_ORDER: 'La lista cambió mientras la editabas. Se recargó; volvé a intentarlo.',
  MODULE_NOT_LICENSED: 'Tu organización no tiene licencia para ese módulo.',
  FORBIDDEN: 'No tenés permiso para administrar la configuración.',
};

const POINTER_MESSAGES: Record<string, string> = {
  '/slug':
    'El identificador debe empezar con una letra minúscula y usar solo minúsculas, números o guiones (máximo 40). "order" está reservado.',
  '/label': 'El nombre es obligatorio (máximo 80 caracteres).',
  '/componentKey':
    'La clave del componente debe tener letras y números, empezando con una letra.',
  '/objectApiName': 'El nombre API del objeto no es válido.',
};

export class NavigationApiError extends SafeError {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'NavigationApiError';
    this.status = status;
    this.code = code;
  }
}

async function toError(res: Response): Promise<NavigationApiError> {
  const body = parseProblem(await res.text().catch(() => '')) ?? {};
  const code = typeof body.code === 'string' ? body.code : undefined;
  let message: string | undefined;
  if (code === 'VALIDATION_ERROR') {
    const errors = (Array.isArray(body.errors) ? body.errors : []) as { pointer?: unknown }[];
    const pointer = errors.find((item) => typeof item.pointer === 'string')?.pointer as string | undefined;
    message = (pointer && POINTER_MESSAGES[pointer]) || 'Los datos enviados no son válidos.';
  } else if (code) {
    message = CODE_MESSAGES[code];
  }
  message ??=
    res.status === 403
      ? CODE_MESSAGES.FORBIDDEN
      : errorText({ status: res.status, code, detail: body.detail ?? body.error });
  return new NavigationApiError(message, res.status, code);
}

// ---- Client ------------------------------------------------------------------------------------

export type Write = { method: 'POST' | 'PUT' | 'PATCH'; path: string; body: unknown };

export async function fetchNavigation(): Promise<AdminNavigationDto> {
  const res = await fetch(NAV_URL, { cache: 'no-store' });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as AdminNavigationDto;
}

export async function write(op: Write): Promise<void> {
  const res = await fetch(`${NAV_URL}${op.path}`, {
    method: op.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(op.body),
  });
  if (!res.ok) throw await toError(res);
}

export const seg = encodeURIComponent;
