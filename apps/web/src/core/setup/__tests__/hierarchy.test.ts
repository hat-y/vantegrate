import { describe, expect, it } from 'vitest';
import type { SetupSection } from '../types';
import { breadcrumbGroupLabel, shouldFlattenGroups } from '../hierarchy';

const LONE: SetupSection = {
  ID: 'administracion',
  LABEL: 'Administración',
  items: [],
  groups: [
    {
      ID: 'user',
      LABEL: 'Usuario',
      items: [
        {
          ID: 'permission-sets',
          LABEL: 'Conjuntos de permisos',
          DESCRIPTION: 'x',
        },
      ],
    },
  ],
};

const MULTI: SetupSection = {
  ID: 'admin',
  LABEL: 'Admin',
  items: [],
  groups: [
    {
      ID: 'a',
      LABEL: 'A',
      items: [{ ID: 'one', LABEL: 'One', DESCRIPTION: 'x' }],
    },
    {
      ID: 'b',
      LABEL: 'B',
      items: [{ ID: 'two', LABEL: 'Two', DESCRIPTION: 'x' }],
    },
  ],
};

describe('setup hierarchy', () => {
  it('keeps a lone group visible (Usuario under Administración)', () => {
    expect(shouldFlattenGroups(LONE)).toBe(false);
    expect(breadcrumbGroupLabel(LONE, 'permission-sets')).toBe('Usuario');
  });

  it('keeps group labels when there are multiple groups', () => {
    expect(shouldFlattenGroups(MULTI)).toBe(false);
    expect(breadcrumbGroupLabel(MULTI, 'two')).toBe('B');
  });
});
