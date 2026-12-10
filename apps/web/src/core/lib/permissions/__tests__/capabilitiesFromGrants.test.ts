import { describe, expect, it } from 'vitest';
import { capabilitiesFromGrants } from '../capabilitiesFromGrants';

describe('capabilitiesFromGrants (Rust /me strings)', () => {
  it('maps customers:read/create/edit/delete onto Customer CRUD', () => {
    const caps = capabilitiesFromGrants('Customer', [
      'customers:read',
      'customers:create',
      'customers:edit',
      'customers:delete',
      'products:read',
    ]);
    expect([...caps].sort()).toEqual(['create', 'delete', 'edit', 'read']);
  });

  it('a user with only :edit can edit, and cannot create, read or delete', () => {
    const caps = capabilitiesFromGrants('Product', ['products:edit']);
    expect([...caps]).toEqual(['edit']);
  });

  it('create and edit are independent', () => {
    expect([...capabilitiesFromGrants('Product', ['products:create'])]).toEqual(['create']);
  });

  it('the legacy :write alone means nothing (Rust never emits it)', () => {
    expect(capabilitiesFromGrants('Product', ['products:write']).size).toBe(0);
  });

  it('viewer-style :read only grants read', () => {
    const caps = capabilitiesFromGrants('Order', ['orders:read']);
    expect([...caps]).toEqual(['read']);
  });

  it('uses singular stripped resource for custom objects', () => {
    const caps = capabilitiesFromGrants('Project__c', ['project:read', 'project:create', 'project:edit']);
    expect(caps.has('read')).toBe(true);
    expect(caps.has('create')).toBe(true);
    expect(caps.has('edit')).toBe(true);
    expect(caps.has('delete')).toBe(false);
  });

  it('does not leak another object\'s grants', () => {
    const caps = capabilitiesFromGrants('Customer', ['products:edit', 'orders:delete']);
    expect(caps.size).toBe(0);
  });

  it('view_all / modify_all alone grant no table capability (visibility only)', () => {
    const caps = capabilitiesFromGrants('Customer', [
      'customers:view_all',
      'customers:modify_all',
    ]);
    expect(caps.size).toBe(0);
  });

  it('maps Category to categories:*', () => {
    const caps = capabilitiesFromGrants('Category', ['categories:read']);
    expect(caps.has('read')).toBe(true);
  });
});
