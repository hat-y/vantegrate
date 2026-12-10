// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { objectAccessLabel } from '../PermissionSetDetail';
import { emptyMatrix } from '../../permissions/grantsMatrix';

const row = (patch: object) => ({
  ...emptyMatrix().find((r) => r.resource === 'customers')!,
  ...patch,
});

describe('objectAccessLabel', () => {
  it('names every action with the Rust grant names', () => {
    expect(
      objectAccessLabel(
        row({
          canRead: true,
          canCreate: true,
          canEdit: true,
          canDelete: true,
          canViewAll: true,
          canModifyAll: true,
        }),
      ),
    ).toBe('Leer, Crear, Editar, Eliminar, Ver todo, Modificar todo');
  });

  it('distinguishes Crear from Editar', () => {
    expect(objectAccessLabel(row({ canRead: true, canCreate: true }))).toBe('Leer, Crear');
    expect(objectAccessLabel(row({ canEdit: true }))).toBe('Editar');
  });

  it('says Sin acceso when nothing is granted', () => {
    expect(objectAccessLabel(row({}))).toBe('Sin acceso');
  });
});
