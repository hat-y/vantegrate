import { describe, expect, it } from 'vitest';
import type { SetupSection } from '../types';
import { matchSetupQuickFind } from '../quickFind';
import { SETUP_REGISTRY } from '../registry';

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
            LABEL: 'Conjuntos de permisos',
            DESCRIPTION: 'Conjuntos reutilizables',
          },
          {
            ID: 'permission-set-groups',
            LABEL: 'Grupos de conjuntos de permisos',
            DESCRIPTION: 'Paquetes de permission sets',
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
    const match = matchSetupQuickFind(SECTIONS, 'paquetes');
    expect([...match.matchedSectionIds]).toEqual(['administracion']);
    expect(match.hits.map((h) => h.itemId)).toEqual(['permission-set-groups']);
    expect(match.hits[0]?.href).toBe('/setup/administracion/permission-set-groups');
  });

  it('expands a matched group to all of its leaves', () => {
    const match = matchSetupQuickFind(SECTIONS, 'usuario');
    expect(match.hits.map((h) => h.itemId)).toEqual([
      'permission-sets',
      'permission-set-groups',
    ]);
  });

  it('returns no hits for a dead-end query', () => {
    const match = matchSetupQuickFind(SECTIONS, 'zzzz');
    expect(match.hits).toEqual([]);
    expect(match.matchedSectionIds.size).toBe(0);
  });

  it('the real Setup registry no longer lists Perfiles / Profiles', () => {
    for (const query of ['perfil', 'profile']) {
      const match = matchSetupQuickFind(SETUP_REGISTRY, query);
      expect(match.hits.map((h) => h.itemId)).not.toContain('profiles');
    }
    const all = matchSetupQuickFind(SETUP_REGISTRY, 'conjuntos de permisos');
    expect(all.hits.map((h) => h.href)).toEqual([
      '/setup/administracion/permission-sets',
      '/setup/administracion/permission-set-groups',
    ]);
  });
});
