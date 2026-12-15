// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  appLabel,
  buenosAiresDay,
  formatDateTime,
  formatDayCell,
  formatSeconds,
  formatUsdMicro,
  hasError,
  initials,
  isMarkedDown,
  isProblem,
  readableResult,
} from '../conversationsFormat';
import { turn } from './conversationFixtures';

const NB = '\u00A0';

describe('formatUsdMicro', () => {
  it('writes integer micro-USD with four decimals, es-AR, rounding half up', () => {
    expect(formatUsdMicro(0)).toBe(`US$${NB}0,0000`);
    expect(formatUsdMicro(214_000)).toBe(`US$${NB}0,2140`);
    expect(formatUsdMicro(49)).toBe(`US$${NB}0,0000`);
    expect(formatUsdMicro(50)).toBe(`US$${NB}0,0001`);
    expect(formatUsdMicro(1_234_567_800)).toBe(`US$${NB}1.234,5678`);
    expect(formatUsdMicro(-5)).toBe(`US$${NB}0,0000`);
  });
});

describe('formatSeconds', () => {
  it('shows one decimal with a comma', () => {
    expect(formatSeconds(1_100)).toBe(`1,1${NB}s`);
    expect(formatSeconds(30_000)).toBe(`30,0${NB}s`);
    expect(formatSeconds(949)).toBe(`0,9${NB}s`);
  });
});

describe('dates are Buenos Aires time whatever the zone of the machine', () => {
  it('formats the date cell and the long form', () => {
    // 19:42 UTC is 16:42 in Buenos Aires (UTC-3, no daylight saving).
    expect(formatDayCell('2026-12-10T19:42:00.000Z')).toEqual({ day: '10 dic', sub: 'jue 16:42' });
    expect(formatDateTime('2026-12-10T19:42:00.000Z')).toBe('jue 10 dic, 16:42');
    // 01:30 UTC of the 11th is still the evening of the 10th there.
    expect(formatDayCell('2026-12-11T01:30:00.000Z').day).toBe('10 dic');
  });

  it('gives the Buenos Aires day for the date filters', () => {
    const now = new Date('2026-12-14T01:00:00.000Z'); // Sunday 13th, 22:00 in Buenos Aires
    expect(buenosAiresDay(now)).toBe('2026-12-13');
    expect(buenosAiresDay(now, 29)).toBe('2026-11-14');
    expect(buenosAiresDay(now, 0)).toBe('2026-12-13');
  });
});

describe('names and flags', () => {
  it('builds initials and app labels', () => {
    expect(initials('Marcela Ibáñez')).toBe('MI');
    expect(initials('Tomás')).toBe('T');
    expect(initials('  ')).toBe('?');
    expect(appLabel('arconte')).toBe('Arconte');
    expect(appLabel('sellium')).toBe('Sellium');
    expect(appLabel('otra')).toBe('Otra');
    expect(appLabel(null)).toBe('');
  });

  it('counts an error or a thumb down as a problem, but not a cancelled run', () => {
    expect(hasError(turn(1))).toBe(false);
    expect(hasError(turn(1, { errorCode: 'timeout' }))).toBe(true);
    expect(hasError(turn(1, { errorCode: 'cancelled' }))).toBe(false);
    const down = { rating: 'down' } as never;
    expect(isMarkedDown(turn(1, { feedback: down }))).toBe(true);
    expect(isMarkedDown(turn(1, { feedback: { rating: 'up' } as never }))).toBe(false);
    expect(isProblem(turn(1))).toBe(false);
    expect(isProblem(turn(1, { feedback: down }))).toBe(true);
    expect(isProblem(turn(1, { errorCode: 'rate_limited' }))).toBe(true);
    expect(isProblem(turn(1, { errorCode: 'cancelled' }))).toBe(false);
  });
});

describe('readableResult', () => {
  it('takes the untrusted-data wrapper off and indents the JSON', () => {
    const raw = '<<<DATO_NO_CONFIABLE id=abc fuente="x">>>\n{"total":53,"items":[]}\n<<<FIN_DATO id=abc>>>';
    expect(readableResult(raw)).toBe('{\n  "total": 53,\n  "items": []\n}');
  });

  it('keeps a clipped result (no closing line, cut JSON) as text', () => {
    const raw = '<<<DATO_NO_CONFIABLE id=abc fuente="x">>>\n{"total":53,"items":[{"a":';
    expect(readableResult(raw)).toBe('{"total":53,"items":[{"a":');
  });

  it('shows anything else as it is', () => {
    expect(readableResult('sin formato')).toBe('sin formato');
    expect(readableResult('{"a":1}')).toBe('{\n  "a": 1\n}');
  });
});
