// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { DailyChart } from '../DailyChart';

afterEach(cleanup);

const days = [
  { day: 1, value: 3, projected: false },
  { day: 2, value: 4, projected: false },
  { day: 3, value: 2, projected: true },
];
const base = {
  days,
  title: 'Conversaciones de marzo',
  caption: 'Conversaciones por día',
  valueHeader: 'Conversaciones',
  formatValue: (v: number) => `${v} chats`,
  formatDay: (d: number) => `${d} de marzo`,
};

describe('DailyChart', () => {
  it('draws a bar per day with a scale, and carries the same figures as a table', () => {
    render(<DailyChart {...base} today={2} />);
    const chart = screen.getByRole('img', { name: 'Conversaciones de marzo' });
    expect(chart.querySelectorAll('rect')).toHaveLength(3);
    expect(chart.querySelectorAll('[data-tick]').length).toBeGreaterThan(1);
    const rows = within(screen.getByRole('table', { name: 'Conversaciones por día' })).getAllByRole('row');
    expect(rows.slice(1).map((r) => r.textContent)).toEqual(['13 chatsReal', '24 chatsReal', '32 chatsProyección']);
    expect(screen.getByText('Días anteriores')).toBeTruthy();
    expect(screen.getByText('Hoy')).toBeTruthy();
    expect(screen.getByText('Proyección', { selector: 'li' })).toBeTruthy();
  });

  it('draws no pace line, today or projection legend when there is none', () => {
    render(<DailyChart {...base} days={days.slice(0, 2)} />);
    expect(screen.queryByText('Hoy')).toBeNull();
    expect(screen.queryByText('Proyección', { selector: 'li' })).toBeNull();
    expect(document.querySelector('[data-pace]')).toBeNull();
  });

  it('gives the axis the width of its longest label, only when it needs more', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect);
    const ticks = () => [...screen.getByRole('img').querySelectorAll('[data-tick]')];
    render(<DailyChart {...base} days={[{ day: 1, value: 1500, projected: false }]} />);
    // A digit of the 12px axis text is about 7px; the label ends at its x.
    for (const tick of ticks()) expect(Number(tick.getAttribute('x'))).toBeGreaterThanOrEqual(tick.textContent!.length * 7);
    cleanup();
    render(<DailyChart {...base} />);
    expect(ticks()[0].getAttribute('x')).toBe('24');
    vi.restoreAllMocks();
  });

  it('draws the pace line with its legend', () => {
    render(<DailyChart {...base} pace={{ value: 5, label: 'Ritmo del tope: 5 por día' }} />);
    expect(document.querySelector('[data-pace]')).toBeTruthy();
    expect(screen.getByText('Ritmo del tope: 5 por día')).toBeTruthy();
  });

  it('names the first of the month instead of the day before it, so the two do not touch', () => {
    const window = [29, 30, 1, 2].map((day) => ({ day, value: 1, projected: false, label: `d${day}` }));
    render(<DailyChart {...base} days={window} />);
    const texts = [...screen.getByRole('img').querySelectorAll('text')].map((t) => t.textContent);
    expect(texts).toContain('1');
    expect(texts).not.toContain('30');
  });
});
