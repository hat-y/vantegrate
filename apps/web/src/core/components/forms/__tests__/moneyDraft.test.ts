import { describe, expect, it } from 'vitest';
import {
  coerceMoneyDraftToCents,
  formatMajorFromCents,
  isMoneyDraft,
  parseMoneyDraftToCents,
} from '../moneyDraft';

describe('formatMajorFromCents', () => {
  it('shows whole units without forcing decimals', () => {
    expect(formatMajorFromCents(0)).toBe('0');
    expect(formatMajorFromCents(129900)).toBe('1299');
  });

  it('keeps two decimals when there are cents', () => {
    expect(formatMajorFromCents(129950)).toBe('1299.50');
    expect(formatMajorFromCents(101)).toBe('1.01');
  });
});

describe('isMoneyDraft', () => {
  it('allows intermediate typing', () => {
    expect(isMoneyDraft('')).toBe(true);
    expect(isMoneyDraft('1')).toBe(true);
    expect(isMoneyDraft('1.')).toBe(true);
    expect(isMoneyDraft('1,')).toBe(true);
    expect(isMoneyDraft('1.5')).toBe(true);
    expect(isMoneyDraft('1.50')).toBe(true);
    expect(isMoneyDraft(',5')).toBe(true);
  });

  it('rejects extra decimals or junk', () => {
    expect(isMoneyDraft('1.234')).toBe(false);
    expect(isMoneyDraft('12a')).toBe(false);
    expect(isMoneyDraft('1.2.3')).toBe(false);
  });
});

describe('parseMoneyDraftToCents', () => {
  it('parses complete majors including comma decimals', () => {
    expect(parseMoneyDraftToCents('')).toBeUndefined();
    expect(parseMoneyDraftToCents('10')).toBe(1000);
    expect(parseMoneyDraftToCents('10.5')).toBe(1050);
    expect(parseMoneyDraftToCents('10,50')).toBe(1050);
  });

  it('does not commit incomplete drafts', () => {
    expect(parseMoneyDraftToCents('1.')).toBeNull();
    expect(parseMoneyDraftToCents('1,')).toBeNull();
    expect(parseMoneyDraftToCents('.')).toBeNull();
  });
});

describe('coerceMoneyDraftToCents', () => {
  it('coerces a trailing separator on blur', () => {
    expect(coerceMoneyDraftToCents('12.')).toBe(1200);
    expect(coerceMoneyDraftToCents('12,')).toBe(1200);
    expect(coerceMoneyDraftToCents('')).toBeUndefined();
  });
});
