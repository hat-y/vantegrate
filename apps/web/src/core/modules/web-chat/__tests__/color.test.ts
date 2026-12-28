import { describe, expect, it } from 'vitest';
import { textOn } from '../color';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const hexOf = (channels: number[]) => `#${channels.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

describe('text over the company colour', () => {
  it('picks white on dark and black on light', () => {
    expect(textOn(hexOf([11, 16, 93]))).toBe('white');
    expect(textOn(hexOf([0, 0, 0]))).toBe('white');
    expect(textOn(hexOf([255, 255, 255]))).toBe('black');
    expect(textOn(hexOf([255, 230, 0]))).toBe('black');
  });

  it('is readable (4.5) on every colour of the cube', () => {
    const steps = Array.from({ length: 18 }, (_, i) => i * 15);
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const hex = hexOf([r, g, b]);
      const text = textOn(hex) === 'white' ? 1 : 0;
      expect(contrast(text, luminance(hex)), hex).toBeGreaterThanOrEqual(4.5);
    }
  });
});
