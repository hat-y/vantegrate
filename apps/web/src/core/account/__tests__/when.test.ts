// How a moment reads for a person: relative to now, in their zone. Explicit zones: no test depends on TZ.
import { describe, expect, it } from 'vitest';
import { lastSignInWords, untilWords, whenWords } from '../when';

const BA = 'America/Argentina/Buenos_Aires';
const now = new Date(Date.UTC(2026, 11, 23, 15, 0)); // 12:00 in Buenos Aires

describe('a past moment', () => {
  it.each([
    [Date.UTC(2026, 11, 23, 13, 24), 'Hoy, 10:24'],
    [Date.UTC(2026, 11, 22, 21, 40), 'Ayer, 18:40'],
    [Date.UTC(2026, 11, 18, 22, 2), '18/12, 19:02'],
    [Date.UTC(2025, 2, 5, 12, 0), '05/03/2025'],
  ])('%s reads %s', (at, words) => {
    expect(whenWords(new Date(at).toISOString(), now, BA)).toBe(words);
  });

  it('counts days in the zone of the person, not in UTC', () => {
    // 01:30 UTC of the 23rd is still the 22nd in Buenos Aires.
    const at = new Date(Date.UTC(2026, 11, 23, 1, 30)).toISOString();
    expect(whenWords(at, now, BA)).toBe('Ayer, 22:30');
    expect(whenWords(at, now, 'UTC')).toBe('Hoy, 01:30');
  });

  it('says «Nunca entró» without a sign-in', () => {
    expect(lastSignInWords(null, now, BA)).toBe('Nunca entró');
    expect(lastSignInWords(new Date(Date.UTC(2026, 11, 23, 13, 0)).toISOString(), now, BA)).toBe('Hoy, 10:00');
  });
});

describe('when a link stops working', () => {
  it.each([
    [Date.UTC(2026, 11, 23, 23, 40), 'hoy a las 20:40'],
    [Date.UTC(2026, 11, 24, 13, 40), 'mañana a las 10:40'],
    [Date.UTC(2026, 11, 28, 13, 40), 'el 28/12 a las 10:40'],
  ])('%s reads %s', (at, words) => {
    expect(untilWords(new Date(at).toISOString(), now, BA)).toBe(words);
  });
});
