import { describe, expect, it } from 'vitest';
import type { SetupSection } from '../types';
import { matchSetupQuickFind } from '../quickFind';
import { SETUP_REGISTRY } from '../registry';
import { setupNavFor } from '../nav';
import { setupSectionsFor } from '../sections';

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

describe('matchSetupQuickFind: regrouped navigation (S11)', () => {
  const NAV: SetupSection[] = [
    {
      ID: 'sellium',
      LABEL: 'Sellium',
      items: [
        {
          ID: 'modelos',
          LABEL: 'Modelos de lenguaje',
          DESCRIPTION: 'Qué modelo usa el asistente.',
          COMING_SOON: true,
        },
        {
          ID: 'carpetas',
          LABEL: 'Carpetas y reglas',
          DESCRIPTION: 'Cómo se ordenan las conversaciones con el modelo.',
          HREF: '/setup/administracion/carpetas',
        },
      ],
    },
    {
      ID: 'personas',
      LABEL: 'Personas y acceso',
      items: [
        {
          ID: 'users',
          LABEL: 'Usuarios',
          DESCRIPTION: 'Cuentas.',
          KEYWORDS: 'invitar alta',
          HREF: '/setup/administracion/users',
        },
      ],
    },
  ];

  it('never returns a Próximamente item, even when it matches', () => {
    const match = matchSetupQuickFind(NAV, 'modelo');
    expect(match.hits.map((h) => h.itemId)).toEqual(['carpetas']);
    expect(match.matchedItemKeys.has('sellium/modelos')).toBe(false);
  });

  it('does not match a group label to reach a Próximamente item', () => {
    const match = matchSetupQuickFind(NAV, 'sellium');
    expect(match.hits.map((h) => h.itemId)).toEqual(['carpetas']);
  });

  it('matches by label, description and keywords, opening the item URL', () => {
    expect(matchSetupQuickFind(NAV, 'invitar').hits[0]?.href).toBe(
      '/setup/administracion/users',
    );
    expect(matchSetupQuickFind(NAV, 'ordenan').hits[0]?.href).toBe(
      '/setup/administracion/carpetas',
    );
  });
});

describe('matchSetupQuickFind: permission catalogue (T6)', () => {
  it('finds the catalogue in the real registry by name', () => {
    for (const query of ['catálogo de permisos', 'solo lectura']) {
      const match = matchSetupQuickFind(SETUP_REGISTRY, query);
      expect(match.hits.map((h) => h.href)).toContain('/setup/administracion/permission-catalog');
    }
  });

  it('finds it in the regrouped Setup navigation by what it answers', () => {
    const match = matchSetupQuickFind(setupNavFor(setupSectionsFor([], [])), 'quién puede');
    expect(match.hits.map((h) => h.href)).toEqual(['/setup/administracion/permission-catalog']);
  });

  it('does not steal the sets and groups search', () => {
    const match = matchSetupQuickFind(SETUP_REGISTRY, 'conjuntos de permisos');
    expect(match.hits.map((h) => h.href)).toEqual([
      '/setup/administracion/permission-sets',
      '/setup/administracion/permission-set-groups',
    ]);
  });
});
