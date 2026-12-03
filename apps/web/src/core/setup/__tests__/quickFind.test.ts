import { describe, expect, it } from 'vitest';
import type { SetupSection } from '../types';
import { matchSetupQuickFind } from '../quickFind';

const SECTIONS: SetupSection[] = [
  {
    ID: 'administracion',
    LABEL: 'Administración',
    items: [],
    groups: [
      {
        ID: 'usuario',
        LABEL: 'Usuario',
        items: [
          {
            ID: 'permission-sets',
            LABEL: 'Permission Sets',
            DESCRIPTION: 'Conjuntos reutilizables',
          },
          {
            ID: 'profiles',
            LABEL: 'Profiles',
            DESCRIPTION: 'Baseline de permisos',
          },
        ],
      },
    ],
  },
  {
    ID: 'agentes',
    LABEL: 'Agentes',
    items: [
      {
        ID: 'catalog',
        LABEL: 'Catálogo',
        DESCRIPTION: 'Agentes disponibles',
      },
    ],
  },
];

describe('matchSetupQuickFind', () => {
  it('returns all sections when query is empty', () => {
    const match = matchSetupQuickFind(SECTIONS, '');
    expect(match.hits).toEqual([]);
    expect(match.matchedSectionIds.has('administracion')).toBe(true);
    expect(match.matchedSectionIds.has('agentes')).toBe(true);
  });

  it('filters to matching leaves and orders hits for Enter', () => {
    const match = matchSetupQuickFind(SECTIONS, 'prof');
    expect([...match.matchedSectionIds]).toEqual(['administracion']);
    expect(match.hits.map((h) => h.itemId)).toEqual(['profiles']);
    expect(match.hits[0]?.href).toBe('/setup/administracion/profiles');
  });

  it('expands a matched group to all of its leaves', () => {
    const match = matchSetupQuickFind(SECTIONS, 'usuario');
    expect(match.hits.map((h) => h.itemId)).toEqual([
      'permission-sets',
      'profiles',
    ]);
  });

  it('returns no hits for a dead-end query', () => {
    const match = matchSetupQuickFind(SECTIONS, 'zzzz');
    expect(match.hits).toEqual([]);
    expect(match.matchedSectionIds.size).toBe(0);
  });
});
