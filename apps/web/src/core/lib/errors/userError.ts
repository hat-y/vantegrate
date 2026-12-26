/**
 * The one translator from a failure (status, code, detail) to the Spanish text a person reads, and
 * the error classes whose message is safe to show. Client-safe: no server-only imports.
 */
import { errorCopyForCode, issueSuffix } from './errorCopy';
import { isPlainSpanish } from './plainSpanish';

export { isPlainSpanish };

const STATUS_COPY_ES: Record<number, string> = {
  400: 'La solicitud no es válida.',
  401: 'Tu sesión venció. Iniciá sesión de nuevo.',
  403: 'No tenés permisos para realizar esta acción.',
  404: 'No se encontró lo que buscabas.',
  405: 'Esta acción no está permitida.',
  409: 'La acción entra en conflicto con el estado actual. Recargá e intentá de nuevo.',
  412: 'Los datos cambiaron desde que los abriste. Recargá e intentá de nuevo.',
  413: 'El contenido es demasiado grande.',
  415: 'Ese tipo de archivo no está permitido.',
  422: 'Revisá los datos ingresados.',
  429: 'Hiciste demasiados intentos. Esperá un momento e intentá de nuevo.',
  500: 'Ocurrió un error en el servidor. Intentá de nuevo.',
  502: 'No se pudo contactar el servidor. Intentá de nuevo.',
  503: 'El servidor no está disponible por el momento. Intentá de nuevo.',
  504: 'El servidor no respondió a tiempo. Intentá de nuevo.',
};

const GENERIC_COPY = 'Ocurrió un error. Intentá de nuevo.';
export const NETWORK_COPY = 'No hay conexión con el servidor. Revisá tu red y reintentá.';

/** Their copy says more than any backend detail. */
const CODE_WINS = new Set(['MODULE_NOT_LICENSED', 'PASSWORD_CHANGE_REQUIRED']);

/** Server failures with their own copy; any other 5xx reads as the caller's fallback or the status. */
const SPECIFIC_5XX = new Set([
  'EMAIL_NOT_SENT',
  'INTEGRATIONS_NOT_CONFIGURED',
  'PERMISSIONS_UNAVAILABLE',
  'CREDENTIALS_NOT_CONFIGURED',
  'CREDENTIAL_UNREADABLE',
  'UPSTREAM_ERROR',
  'UPSTREAM_MALFORMED',
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_NOT_CONFIGURED',
  'STORAGE_ERROR',
  'STORAGE_NOT_CONFIGURED',
  'NOT_READY',
  'VANTIOS_TRANSCRIPTION_BUSY',
  'VANTIOS_TRANSCRIPTION_TIMEOUT',
  'VANTIOS_TRANSCRIPTION_FAILED',
  'VANTIOS_VOICE_UNAVAILABLE',
]);

/** Server failures whose backend detail is curated Spanish that names what to fix. */
const CURATED_5XX_DETAIL = new Set([
  'IMPORT_NOT_SAVED',
  'IMPORT_UNCONFIRMED',
  // Somebody else's write is in the way: the sentence says to try again and that nothing was saved.
  'BUSY',
  'UPSTREAM_NOT_CONFIGURED',
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_ERROR',
  'UPSTREAM_MALFORMED',
  'STORAGE_NOT_CONFIGURED',
  'STORAGE_ERROR',
  'NOT_READY',
  'EMAIL_IMAP_TEST_FAILED',
  'PERMISSIONS_UNAVAILABLE',
  'VANTIOS_ATTACHMENT_UNREADABLE',
]);

export interface ErrorInput {
  /** HTTP status; 0 or absent is a network failure. */
  status?: number | null;
  code?: unknown;
  detail?: unknown;
  /** What the screen says when nothing more precise is safe. */
  fallback?: string;
}

export function errorText({ status, code, detail, fallback }: ErrorInput): string {
  const key = typeof code === 'string' ? code : '';
  const copy = key ? errorCopyForCode(key) : undefined;
  const safe = typeof detail === 'string' && isPlainSpanish(detail) ? detail.trim() : undefined;
  const statusCopy = status ? (STATUS_COPY_ES[status] ?? GENERIC_COPY) : NETWORK_COPY;
  if (!status || status >= 500) {
    if (safe && CURATED_5XX_DETAIL.has(key)) return safe;
    if (copy && SPECIFIC_5XX.has(key)) return copy;
    return fallback ?? statusCopy;
  }
  if (copy && CODE_WINS.has(key)) return copy;
  return safe ?? copy ?? fallback ?? statusCopy;
}

/** An error whose `message` was written for people. */
export class SafeError extends Error {
  readonly userSafe = true;
}

/**
 * The text a screen may show for anything caught: the message of a `SafeError` (still gated), or
 * `fallback`. Strings and plain objects (what a server action hands back) are gated too.
 */
export function userMessage(err: unknown, fallback: string): string {
  if (typeof err === 'string') return isPlainSpanish(err) ? err : fallback;
  if (!err || typeof err !== 'object') return fallback;
  const { userSafe, message, code } = err as { userSafe?: unknown; message?: unknown; code?: unknown };
  if (err instanceof Error && userSafe !== true) return fallback;
  if (typeof message === 'string' && isPlainSpanish(message)) return message;
  return (typeof code === 'string' ? errorCopyForCode(code) : undefined) ?? fallback;
}

/** A 503 `BUSY`: the company is saving something big. Nothing was done; try again. */
export function isBusy(err: unknown): boolean {
  return (err as { code?: unknown } | null | undefined)?.code === 'BUSY';
}

/**
 * A 5xx or a timeout (no network reaches the screens as a 502): the request may have been done
 * and only its answer lost. Anything else is a clear refusal.
 */
export function answerLost(err: unknown): boolean {
  if (isBusy(err)) return false;
  const { status, statusCode } = (err ?? {}) as { status?: unknown; statusCode?: unknown };
  const code = Number(status ?? statusCode);
  return code >= 500 || code === 408;
}

export type ProblemBody = Record<string, unknown>;

export function parseProblem(text: string): ProblemBody | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as ProblemBody)
      : null;
  } catch {
    return null;
  }
}

/** A failed backend call. `body` is for decoders only and is never shown. */
export class BackendError extends SafeError {
  readonly status: number;
  readonly code: string | null;
  readonly body: ProblemBody | null;

  constructor(status: number, body: ProblemBody | null = null, fallback?: string) {
    const code = typeof body?.code === 'string' ? body.code : null;
    super(errorText({ status, code, detail: body?.detail ?? body?.message, fallback }));
    this.name = 'BackendError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** Password strength answers `level:N` and `hint:<code>` entries that the forms read. */
const MACHINE_HINT = /^(level:\d+|hint:[a-z0-9_]+)$/;

/** The `errors[].detail` of a problem, safe to put next to a field. */
export function safeFieldDetail(detail: string): string {
  return MACHINE_HINT.test(detail) || isPlainSpanish(detail) ? detail : issueSuffix(detail);
}
