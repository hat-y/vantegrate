import { describe, expect, it } from 'vitest';
import {
  formatMessageClock,
  formatThreadDayLabel,
  interventionWindowErrorMessage,
  isLiveForIntervention,
  localDayKey,
  WINDOW_EXPIRED_COPY,
} from '../chatInterventionWindow';

describe('isLiveForIntervention', () => {
  const now = new Date('2026-08-11T18:00:00.000Z');

  it('is live when last activity is within 24h', () => {
    expect(
      isLiveForIntervention('2026-08-11T10:00:00.000Z', now),
    ).toBe(true);
  });

  it('is not live when last activity is older than 24h', () => {
    expect(
      isLiveForIntervention('2026-08-10T17:59:00.000Z', now),
    ).toBe(false);
  });

  it('is live at the exact 24h boundary', () => {
    expect(
      isLiveForIntervention('2026-08-10T18:00:00.000Z', now),
    ).toBe(true);
  });

  it('returns false for invalid dates', () => {
    expect(isLiveForIntervention(null, now)).toBe(false);
    expect(isLiveForIntervention('not-a-date', now)).toBe(false);
  });
});

describe('formatThreadDayLabel', () => {
  // Use local noon to avoid timezone edge cases around midnight.
  const now = new Date(2026, 7, 11, 12, 0, 0); // Aug 11 2026 local

  it('labels today as Hoy', () => {
    expect(formatThreadDayLabel(new Date(2026, 7, 11, 9, 30), now)).toBe('Hoy');
  });

  it('labels yesterday as Ayer', () => {
    expect(formatThreadDayLabel(new Date(2026, 7, 10, 22, 0), now)).toBe(
      'Ayer',
    );
  });

  it('formats older days with long Spanish date', () => {
    const label = formatThreadDayLabel(new Date(2026, 7, 1, 15, 0), now);
    expect(label.toLowerCase()).toContain('agosto');
    expect(label).toContain('2026');
    expect(label).toMatch(/1/);
  });
});

describe('localDayKey + clock', () => {
  it('builds YYYY-MM-DD local keys', () => {
    expect(localDayKey(new Date(2026, 7, 11, 3, 0))).toBe('2026-08-11');
  });

  it('formats HH:mm without locale am/pm', () => {
    // Instants in UTC: the clock is Buenos Aires (UTC-3) whatever the machine's zone (CI runs in UTC).
    expect(formatMessageClock(new Date(Date.UTC(2026, 7, 11, 12, 5)))).toBe('09:05');
    expect(formatMessageClock(new Date(Date.UTC(2026, 7, 11, 19, 29)))).toBe('16:29');
    // Midnight in Buenos Aires stays 00:xx (h23), never 24:xx or a.m./p.m.
    expect(formatMessageClock(new Date(Date.UTC(2026, 7, 11, 3, 30)))).toBe('00:30');
    expect(formatMessageClock(new Date(Date.UTC(2026, 7, 11, 18, 5)))).toBe('15:05');
  });
});

describe('interventionWindowErrorMessage', () => {
  it('maps backend 24h conflict copy', () => {
    expect(
      interventionWindowErrorMessage(
        'Conversation is not live for intervention (>24h since last activity)',
      ),
    ).toBe(WINDOW_EXPIRED_COPY);
  });

  it('returns null for unrelated errors', () => {
    expect(interventionWindowErrorMessage('cooldown')).toBeNull();
  });
});
