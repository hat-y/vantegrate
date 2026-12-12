import { describe, expect, it } from 'vitest';
import { VantiosDiffKind } from '@vantegrate/api-types';
import { formatCents, formatUsd, parseCents } from '../money';
import { diffLines } from '../lineDiff';

describe('money in cents (es-AR, integer math)', () => {
  it.each([
    ['150', 15000],
    ['150,00', 15000],
    ['150,5', 15050],
    ['1.234,56', 123456],
    ['0,07', 7],
    ['1.000', 100000],
    ['90071992547409,91', 9007199254740991],
  ])('parses %s as %d cents', (text, cents) => {
    expect(parseCents(text)).toBe(cents);
  });

  it.each(['', 'abc', '1,234', '1.23', '12,345', '-5', '1..000', '1,5,5', '999999999999999999,00'])(
    'refuses %s',
    (text) => {
      expect(parseCents(text)).toBeNull();
    },
  );

  it('formats cents with thousands dots and two decimals', () => {
    expect(formatCents(0)).toBe('0,00');
    expect(formatCents(5)).toBe('0,05');
    expect(formatCents(123456)).toBe('1.234,56');
    expect(formatUsd(4120)).toBe('US$ 41,20');
    expect(parseCents(formatCents(987654321))).toBe(987654321);
  });
});

describe('diffLines', () => {
  it('marks removed and added lines and keeps the common ones', () => {
    const lines = diffLines('a\nb\nc', 'a\nc\nd');
    expect(lines).toEqual([
      { kind: VantiosDiffKind.Same, text: 'a' },
      { kind: VantiosDiffKind.Removed, text: 'b' },
      { kind: VantiosDiffKind.Same, text: 'c' },
      { kind: VantiosDiffKind.Added, text: 'd' },
    ]);
  });

  it('treats an empty side as nothing, not as one empty line', () => {
    expect(diffLines('', 'x')).toEqual([{ kind: VantiosDiffKind.Added, text: 'x' }]);
    expect(diffLines('x', '')).toEqual([{ kind: VantiosDiffKind.Removed, text: 'x' }]);
  });
});
