import { describe, expect, it } from 'vitest';
import { capabilitiesFromGrants } from '../capabilitiesFromGrants';

describe('capabilitiesFromGrants', () => {
  it('maps customers:read/write/delete onto Customer CRUD', () => {
    const caps = capabilitiesFromGrants('Customer', [
      'customers:read',
      'customers:write',
      'customers:delete',
      'products:read',
    ]);
    expect([...caps].sort()).toEqual(['create', 'delete', 'edit', 'read']);
  });

  it('maps :write to both create and edit (Setup object matrix)', () => {
    const caps = capabilitiesFromGrants('Product', ['products:write']);
    expect(caps.has('create')).toBe(true);
    expect(caps.has('edit')).toBe(true);
    expect(caps.has('read')).toBe(false);
    expect(caps.has('delete')).toBe(false);
  });

  it('viewer-style :read only grants read', () => {
    const caps = capabilitiesFromGrants('Order', ['orders:read']);
    expect([...caps]).toEqual(['read']);
  });

  it('uses singular stripped resource for custom objects', () => {
    const caps = capabilitiesFromGrants('Project__c', ['project:read', 'project:write']);
    expect(caps.has('read')).toBe(true);
    expect(caps.has('create')).toBe(true);
    expect(caps.has('edit')).toBe(true);
    expect(caps.has('delete')).toBe(false);
  });

  it('does not leak another object\'s grants', () => {
    const caps = capabilitiesFromGrants('Customer', ['products:write', 'orders:delete']);
    expect(caps.size).toBe(0);
  });

  it('treats view_all / modify_all as read / write', () => {
    const caps = capabilitiesFromGrants('Customer', [
      'customers:view_all',
      'customers:modify_all',
    ]);
    expect(caps.has('read')).toBe(true);
    expect(caps.has('create')).toBe(true);
    expect(caps.has('edit')).toBe(true);
    expect(caps.has('delete')).toBe(false);
  });

  it('maps Category to categories:*', () => {
    const caps = capabilitiesFromGrants('Category', ['categories:read']);
    expect(caps.has('read')).toBe(true);
  });
});
