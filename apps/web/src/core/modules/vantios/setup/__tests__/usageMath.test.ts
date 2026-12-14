import { describe, expect, it } from 'vitest';
import { USAGE } from './fixtures';
import {
  costMicro,
  microToCents,
  monthLabel,
  monthSeries,
  nextMonthName,
  projectedMonthMicro,
  scaleToMonth,
  sharePercent,
} from '../usageMath';

describe('usage math', () => {
  it('projects the rest of the month at the weekday and weekend pace of the last two weeks', () => {
    const series = monthSeries(USAGE);
    expect(series).toHaveLength(31);
    expect(series.filter((d) => !d.projected)).toHaveLength(13);
    expect(series[0]).toEqual({ day: 1, micro: 3_400_000, projected: false });
    // Dec 14 is a Monday: 9 weekdays spent 37,40 → 4.155.556 micro-USD; Dec 19 is a Saturday: (0,9+0,7+1,1+1,1)/4.
    expect(series[13]).toEqual({ day: 14, micro: 4_155_556, projected: true });
    expect(series[18]).toEqual({ day: 19, micro: 950_000, projected: true });
    expect(projectedMonthMicro(USAGE)).toBe(41_200_000 + 14 * 4_155_556 + 4 * 950_000);
  });

  it('counts a day without usage as zero when it learns the pace, and learns only from the last 14 days', () => {
    const usage = {
      ...USAGE,
      monthToDateMicroUsd: 2_000_000,
      today: '2026-12-20',
      byDay: [
        { day: '2026-12-02', costMicroUsd: 90_000_000, costCents: 9000 }, // before the window
        { day: '2026-12-19', costMicroUsd: 1_000_000, costCents: 100 },
        { day: '2026-12-20', costMicroUsd: 1_000_000, costCents: 100 },
      ],
    };
    const series = monthSeries(usage);
    // Window: Dec 7-20 (the spend of Dec 2 is out of it). Dec 19 and 20 are the weekend that was
    // spent: (1 + 1 + 0 + 0) / 4 weekend days of the window; the 10 weekdays spent nothing.
    expect(series[20]).toEqual({ day: 21, micro: 0, projected: true }); // Monday
    expect(series[25]).toEqual({ day: 26, micro: 500_000, projected: true }); // Saturday
  });

  it('prices tokens in integer micro-USD without losing precision on large volumes', () => {
    // 168 M tokens in at US$ 0,10 and 14,6 M out at US$ 0,50 per million.
    expect(costMicro(168_000_000, 14_600_000, 100_000, 500_000)).toBe(24_100_000);
    expect(costMicro(9_000_000_000, 0, 10_000_000, 0)).toBe(90_000_000_000);
    expect(costMicro(0, 0, 100_000, 500_000)).toBe(0);
    expect(Number.isInteger(costMicro(1, 1, 3, 3))).toBe(true);
  });

  it('scales the month so far to the whole month, and to zero when nothing was spent', () => {
    expect(scaleToMonth(24_100_000, 41_200_000, 103_177_784)).toBe(60_353_995);
    expect(scaleToMonth(5, 0, 100)).toBe(0);
  });

  it('rounds shares down so they never add up to more than 100, and cents to the nearest', () => {
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(2, 3)).toBe(66);
    expect(sharePercent(5, 0)).toBe(0);
    expect(microToCents(4_995_000)).toBe(500);
    expect(microToCents(4_994_999)).toBe(499);
  });

  it('names the month in Spanish, and the next one across the year', () => {
    expect(monthLabel('2026-12-01')).toBe('Diciembre 2026');
    expect(nextMonthName('2026-12-01')).toBe('enero');
    expect(nextMonthName('2026-02-01')).toBe('marzo');
  });
});
