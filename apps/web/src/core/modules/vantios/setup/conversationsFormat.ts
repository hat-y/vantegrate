import type { VantiosConversationTurnDto } from '@vantegrate/api-types';

/**
 * Text and number formats of Setup › VantiOS › Conversaciones (artboard 05). Money is integer
 * micro-USD turned into text by integer arithmetic (AGENTS.md rule 4), never a float; dates are
 * shown in Buenos Aires time whatever the browser's zone is.
 */

const TIME_ZONE = 'America/Argentina/Buenos_Aires';
const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** `214000` → `"US$ 0,2140"` (four decimals, rounded half up; the space is a no-break space). */
export function formatUsdMicro(micro: number): string {
  const tenThousandths = Math.floor((Math.max(0, micro) + 50) / 100);
  const whole = nf0.format(Math.floor(tenThousandths / 10_000));
  return `US$\u00A0${whole},${String(tenThousandths % 10_000).padStart(4, '0')}`;
}

/** `1100` → `"1,1 s"`. */
export function formatSeconds(ms: number): string {
  return `${nf1.format(ms / 1000)}\u00A0s`;
}

export function formatCount(n: number): string {
  return nf0.format(n);
}

/** `1234` → `"1.234"`; used for the token counts of the tooltips. */
export const formatTokens = formatCount;

function parts(iso: string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('es-AR', { timeZone: TIME_ZONE, hour12: false, ...options }).formatToParts(
    new Date(iso),
  )) {
    out[part.type] = part.value.replace(/\.$/, '');
  }
  return out;
}

/** `{ day: '10 dic', sub: 'jue 16:42' }` for the date column of the table. */
export function formatDayCell(iso: string): { day: string; sub: string } {
  const p = parts(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return { day: `${p.day} ${p.month}`, sub: `${p.weekday} ${p.hour}:${p.minute}` };
}

/** `"jue 10 dic, 16:42"`. */
export function formatDateTime(iso: string): string {
  const p = parts(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}

/** `YYYY-MM-DD` of `now` in Buenos Aires, minus `daysBack` days (the filter «Últimos 30 días»). */
export function buenosAiresDay(now: Date, daysBack = 0): string {
  const p = parts(new Date(now.getTime() - daysBack * 86_400_000).toISOString(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return `${p.year}-${p.month}-${p.day}`;
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : '';
  return `${first}${last}`.toUpperCase();
}

const KNOWN_APPS: Record<string, string> = { arconte: 'Arconte', sellium: 'Sellium' };

/** `arconte` → `Arconte`; an unknown slug is shown capitalised. */
export function appLabel(slug: string | null | undefined): string {
  if (!slug) return '';
  return KNOWN_APPS[slug] ?? slug.charAt(0).toUpperCase() + slug.slice(1);
}

/** A turn that ended in an error (a run the person cancelled is not an error) or got a 👎. */
export function hasError(turn: Pick<VantiosConversationTurnDto, 'errorCode'>): boolean {
  return !!turn.errorCode && turn.errorCode !== 'cancelled';
}

export function isMarkedDown(turn: Pick<VantiosConversationTurnDto, 'feedback'>): boolean {
  return (turn.feedback?.rating as string | undefined) === 'down';
}

export function isProblem(turn: VantiosConversationTurnDto): boolean {
  return hasError(turn) || isMarkedDown(turn);
}

/** The chips of the feedback, as the person read them. */
export const REASON_LABELS: Record<string, string> = {
  not_understood: 'No entendió la pregunta',
  wrong_data: 'Datos incorrectos',
  too_slow: 'Muy lento',
  other: 'Otro',
};

const OPENING = /^<<<DATO_NO_CONFIABLE[^\n]*>>>\n/;
const CLOSING = /\n<<<FIN_DATO[^\n]*>>>\s*$/;

/**
 * What a tool returned to the model, for a person: the untrusted-data wrapper is taken off (the
 * closing line may be missing when the result was clipped) and JSON is indented. Anything else is
 * shown as it is.
 */
export function readableResult(raw: string): string {
  const inner = raw.replace(OPENING, '').replace(CLOSING, '');
  try {
    return JSON.stringify(JSON.parse(inner), null, 2);
  } catch {
    return inner;
  }
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

/** Server-side order key of the table's columns. */
export type SortKey = 'fecha' | 'persona' | 'titulo' | 'turnos' | 'herramientas' | 'costo' | 'latencia' | 'estado';
