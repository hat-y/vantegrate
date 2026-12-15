// @vitest-environment jsdom
// The access levels of an object, named from its real grants (the list in «Datos» and the summary).
import { describe, expect, it } from 'vitest';
import { levelLabel, levelOfRow } from '../permission-set-detail/model';
import { grantsToMatrix } from '../../permissions/grantsMatrix';
import { FALLBACK_OBJECT_CATALOG } from '../../permissions/objectCatalog';

const label = (grants: string[]) =>
  levelLabel(levelOfRow(grantsToMatrix(grants, FALLBACK_OBJECT_CATALOG).find((r) => r.resource === 'customers')!));

describe('access level names', () => {
  it('names the four levels from the grants', () => {
    expect(label([])).toBe('Sin acceso');
    expect(label(['customers:read'])).toBe('Solo ver');
    expect(label(['customers:read', 'customers:create', 'customers:edit'])).toBe('Ver y editar');
    expect(
      label([
        'customers:read',
        'customers:create',
        'customers:edit',
        'customers:delete',
        'customers:view_all',
        'customers:modify_all',
      ]),
    ).toBe('Control total');
  });

  it('says Personalizado when no level matches, and reads the legacy :write as create + edit', () => {
    expect(label(['customers:read', 'customers:delete'])).toBe('Personalizado');
    expect(label(['customers:read', 'customers:write'])).toBe('Ver y editar');
  });
});
