import { describe, expect, it } from 'vitest';
import { formatListStamp } from '../chatInterventionWindow';

// Thursday 2026-08-13 15:00 in Buenos Aires (UTC-3).
const NOW = Date.UTC(2026, 7, 13, 18, 0);
const at = (...d: [number, number, number, number, number]) => new Date(Date.UTC(...d)).toISOString();

describe('date of a row of the list', () => {
  it.each([
    ['the hour for today', at(2026, 7, 13, 12, 5), '09:05'],
    ['today until the midnight of Buenos Aires', at(2026, 7, 13, 3, 0), '00:00'],
    ['«Ayer» from a minute before it', at(2026, 7, 13, 2, 59), 'Ayer'],
    ['the weekday within the week', at(2026, 7, 11, 15, 0), 'mar'],
    ['the weekday six days back', at(2026, 7, 7, 15, 0), 'vie'],
    ['day and month a week back', at(2026, 7, 6, 15, 0), '06/08'],
    ['with the year when it is another', at(2025, 11, 31, 15, 0), '31/12/2025'],
  ])('%s', (_name, value, shown) => {
    expect(formatListStamp(value, NOW)).toBe(shown);
  });

  it('says nothing for no date', () => {
    expect(formatListStamp('', NOW)).toBe('');
  });
});
