/** How the summaries write their figures (T15): durations in words and shares out of a hundred. */

/** Whole seconds as a person says them: «4 min», «3 h», «2 días». */
export function durationText(seconds: number): string {
  if (seconds < 60) return 'menos de 1 min';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(seconds / 3600);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(seconds / 86_400);
  return days === 1 ? '1 día' : `${days} días`;
}

/** «2 de cada 100»; something that happened is never told as zero. */
export function outOfHundred(part: number, total: number): string {
  const rounded = Math.round((part * 100) / total);
  return part > 0 && rounded === 0 ? 'Menos de 1 de cada 100' : `${rounded} de cada 100`;
}

/** Every day of the month of `monthStart`, with the value of each and the days after `today` empty. */
export function monthDays(
  { monthStart, today, daysInMonth }: { monthStart: string; today: string; daysInMonth: number },
  values: ReadonlyArray<{ day: string; conversations: number }>,
) {
  const byDay = new Map(values.map((v) => [v.day, v.conversations]));
  return Array.from({ length: daysInMonth }, (_, i) => {
    const date = `${monthStart.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
    return { day: i + 1, value: byDay.get(date) ?? 0, projected: false, future: date > today };
  });
}
