/**
 * How a moment reads for a person: relative to now, in their own time zone (the browser's, unless
 * one is given).
 */

const DAY_MS = 86_400_000;

function parts(at: Date, timeZone?: string) {
  const found = new Intl.DateTimeFormat('es-AR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(at);
  const of = (type: Intl.DateTimeFormatPartTypes) => found.find((p) => p.type === type)!.value;
  const [year, month, day] = [of('year'), of('month'), of('day')];
  return {
    year,
    short: `${day}/${month}`,
    time: `${of('hour')}:${of('minute')}`,
    /** The calendar day as a number of days, to compare days whatever their hours. */
    days: Date.UTC(Number(year), Number(month) - 1, Number(day)) / DAY_MS,
  };
}

/** «Hoy, 10:24», «Ayer, 18:40», «18/12, 19:02»; with the year, and no time, from an older year. */
export function whenWords(iso: string, now: Date = new Date(), timeZone?: string): string {
  const at = parts(new Date(iso), timeZone);
  const today = parts(now, timeZone);
  if (at.days === today.days) return `Hoy, ${at.time}`;
  if (at.days === today.days - 1) return `Ayer, ${at.time}`;
  return at.year === today.year ? `${at.short}, ${at.time}` : `${at.short}/${at.year}`;
}

export function lastSignInWords(iso: string | null | undefined, now?: Date, timeZone?: string): string {
  return iso ? whenWords(iso, now, timeZone) : 'Nunca entró';
}

/** The end of a deadline: «hoy a las 20:40», «mañana a las 10:40», «el 28/12 a las 10:40». */
export function untilWords(iso: string, now: Date = new Date(), timeZone?: string): string {
  const at = parts(new Date(iso), timeZone);
  const today = parts(now, timeZone);
  const day = at.days === today.days ? 'hoy' : at.days === today.days + 1 ? 'mañana' : `el ${at.short}`;
  return `${day} a las ${at.time}`;
}
