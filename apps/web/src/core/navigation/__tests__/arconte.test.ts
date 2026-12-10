import { describe, it, expect } from 'vitest';
import { ARCONTE_NAV } from '../arconte';

describe('ARCONTE_NAV', () => {
  it('matches the expected NavApp shape', () => {
    expect(ARCONTE_NAV).toMatchSnapshot();
  });

  it('has the correct application ID', () => {
    expect(ARCONTE_NAV.ID).toBe('app-arconte');
    expect(ARCONTE_NAV.NAME).toBe('arconte');
    expect(ARCONTE_NAV.LABEL).toBe('Arconte');
    expect(ARCONTE_NAV.ICON).toBe('arconte');
  });

  it('has Estadísticas, Mesa de entrada and Consola, in that order (no pilot tab)', () => {
    expect(ARCONTE_NAV.tabs.map((t) => [t.LABEL, t.SLUG, t.COMPONENT_KEY])).toEqual([
      ['Estadísticas', 'estadisticas', 'ArconteStatsPage'],
      ['Mesa de entrada', 'mesa-de-entrada', 'ArconteInboxPage'],
      ['Consola', 'consola', 'ArconteConsolePage'],
    ]);
    expect(ARCONTE_NAV.tabs.map((t) => t.SORT_ORDER)).toEqual([1, 2, 3]);
    expect(ARCONTE_NAV.tabs.some((t) => t.SLUG === 'process')).toBe(false);
  });

  it('every tab APP_ID matches the parent NavApp ID', () => {
    for (const tab of ARCONTE_NAV.tabs) expect(tab.APP_ID).toBe(ARCONTE_NAV.ID);
  });
});
