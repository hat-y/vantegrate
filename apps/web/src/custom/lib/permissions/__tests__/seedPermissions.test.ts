// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { seedPermissions, SEED_VERSION } from '@/custom/lib/permissions/seedPermissions';

describe('seedPermissions', () => {
  it('exposes a SEED_VERSION constant (transitional fallback marker)', () => {
    expect(SEED_VERSION).toBe('2026-08-05');
  });

  it('admin profile gets full CRUD on every built-in table', () => {
    const map = seedPermissions('admin');
    expect(map.Category?.has('read')).toBe(true);
    expect(map.Category?.has('create')).toBe(true);
    expect(map.Category?.has('edit')).toBe(true);
    expect(map.Category?.has('delete')).toBe(true);
    expect(map.Customer?.has('read')).toBe(true);
    expect(map.Customer?.has('create')).toBe(true);
    expect(map.Customer?.has('edit')).toBe(true);
    expect(map.Customer?.has('delete')).toBe(true);
    expect(map.Product?.has('read')).toBe(true);
    expect(map.Product?.has('delete')).toBe(true);
    expect(map.Order?.has('read')).toBe(true);
    expect(map.Order?.has('edit')).toBe(true);
  });

  it('agent profile gets read+edit on every built-in (no create, no delete)', () => {
    const map = seedPermissions('agent');
    expect(map.Customer?.has('read')).toBe(true);
    expect(map.Customer?.has('edit')).toBe(true);
    expect(map.Customer?.has('create')).toBe(false);
    expect(map.Customer?.has('delete')).toBe(false);
  });

  it('user profile gets read only on every built-in', () => {
    const map = seedPermissions('user');
    expect(map.Customer?.has('read')).toBe(true);
    expect(map.Customer?.has('create')).toBe(false);
    expect(map.Customer?.has('edit')).toBe(false);
    expect(map.Customer?.has('delete')).toBe(false);
  });

  it('unknown apiName is not present in the map (deny-by-default)', () => {
    const map = seedPermissions('admin');
    expect(map['NonExistent__c']).toBeUndefined();
  });
});
