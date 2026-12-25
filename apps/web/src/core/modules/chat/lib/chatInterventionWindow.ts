/**
 * Front mirror of bravik-back chat console intervention window.
 * Source of truth for mutations remains the backend; this gates UI only.
 */

export const INTERVENTION_WINDOW_MS = 24 * 60 * 60 * 1000;

export const WINDOW_EXPIRED_COPY =
  'Pasaron más de 24 h desde la última actividad. No se puede tomar el control.';

export function toMillis(value: Date | string | number | null | undefined): number {
  if (value == null) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function isLiveForIntervention(
  lastMessageDate: Date | string | number | null | undefined,
  now: Date | number | null | undefined = new Date(),
): boolean {
  const lastMs = toMillis(lastMessageDate);
  if (!Number.isFinite(lastMs)) return false;
  const ref = now ?? new Date();
  const nowMs = toMillis(ref);
  if (!Number.isFinite(nowMs)) return false;
  return lastMs >= nowMs - INTERVENTION_WINDOW_MS;
}

/** Calendar day key in local TZ: YYYY-MM-DD */
export function localDayKey(value: Date | string | number): string | null {
  const ms = toMillis(value);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * WhatsApp-style day label for thread separators.
 * Hoy / Ayer / "11 de agosto de 2026"
 */
export function formatThreadDayLabel(
  value: Date | string | number,
  now: Date | number = new Date(),
  locale = 'es-AR',
): string {
  const ms = toMillis(value);
  if (!Number.isFinite(ms)) return '';

  const day = new Date(ms);
  const ref = new Date(toMillis(now));

  const startOfToday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const startOfMsg = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const diffDays = Math.round(
    (startOfToday.getTime() - startOfMsg.getTime()) / (24 * 60 * 60 * 1000),
  );

  if (diffDays === 0) return 'Hoy';
  if (diffDays === 1) return 'Ayer';

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(day);
}

/**
 * Local HH:mm rendered in a fixed timezone (America/Argentina/Buenos_Aires).
 *
 * Earlier this used `new Date(ms).getHours()` (runtime local time), but
 * the VantegrateCoreApp container runs in UTC, so the server-rendered
 * value was always 3 hours ahead of the operator's wall clock. Using
 * Intl.DateTimeFormat with an explicit timeZone makes the output
 * deterministic: same value on server (UTC) and client (America/
 * Argentina/Buenos_Aires), so React hydration does not mismatch. The
 * `es-AR` locale with `hourCycle: 'h23'` gives `HH:mm` (24-hour,
 * zero-padded) without the "p. m." suffix and its narrow-space trap.
 */
const CLOCK_TZ = 'America/Argentina/Buenos_Aires';
export function formatMessageClock(value: Date | string | number): string {
  const ms = toMillis(value);
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: CLOCK_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(ms));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Date of a row of the list: the hour today, then «Ayer», the weekday, and the date. */
export function formatListStamp(value: Date | string | number, now: Date | number = Date.now()): string {
  const ms = toMillis(value);
  if (!Number.isFinite(ms)) return '';
  // The calendar day in the zone of the clock, so server and browser agree.
  const calendar = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLOCK_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const day = calendar.format(ms);
  const today = calendar.format(toMillis(now));
  const daysAgo = Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);
  if (daysAgo <= 0) return formatMessageClock(ms);
  if (daysAgo === 1) return 'Ayer';
  if (daysAgo < 7) {
    return new Intl.DateTimeFormat('es-AR', { timeZone: CLOCK_TZ, weekday: 'short' }).format(ms).replace('.', '');
  }
  const [year, month, date] = day.split('-');
  return year === today.slice(0, 4) ? `${date}/${month}` : `${date}/${month}/${year}`;
}

/** Map backend ConflictError / generic 409 text to operator Spanish. */
export function interventionWindowErrorMessage(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (
    lower.includes('24h') ||
    lower.includes('24 h') ||
    lower.includes('not live for intervention') ||
    lower.includes('more than 24')
  ) {
    return WINDOW_EXPIRED_COPY;
  }
  return null;
}
