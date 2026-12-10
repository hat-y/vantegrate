import { describe, expect, it } from 'vitest';
import {
  fieldApiNameVariants,
  fieldCapabilitiesFromGrants,
  resourceHasFlsGrants,
} from '../fieldCapabilitiesFromGrants';

describe('fieldApiNameVariants', () => {
  it('pairs stored __c with payload base', () => {
    expect(fieldApiNameVariants('Name__c')).toEqual(['Name__c', 'Name']);
    expect(fieldApiNameVariants('Name')).toEqual(['Name', 'Name__c']);
  });
});

describe('resourceHasFlsGrants', () => {
  it('ignores object-level and other-object FLS', () => {
    expect(
      resourceHasFlsGrants('customers', [
        'customers:read',
        'customers:create', 'customers:edit',
        'products.Name:read',
      ]),
    ).toBe(false);
    expect(
      resourceHasFlsGrants('customers', [
        'customers:read',
        'customers.Name:read',
      ]),
    ).toBe(true);
  });
});

describe('fieldCapabilitiesFromGrants', () => {
  it('fail-opens to object CRUD when no FLS keys exist for the resource', () => {
    const name = fieldCapabilitiesFromGrants('Customer', 'Name', [
      'customers:read',
      'customers:create', 'customers:edit',
    ]);
    expect(name).toEqual({ canRead: true, canEdit: true, canCreate: true });
  });

  it('AND-gates Name read-only while email stays editable', () => {
    const grants = [
      'customers:read',
      'customers:create', 'customers:edit',
      'customers.Name:read',
      'customers.email:read',
      'customers.email:edit',
    ];
    expect(fieldCapabilitiesFromGrants('Customer', 'Name', grants)).toEqual({
      canRead: true,
      canEdit: false,
      canCreate: true,
    });
    expect(fieldCapabilitiesFromGrants('Customer', 'email', grants)).toEqual({
      canRead: true,
      canEdit: true,
      canCreate: true,
    });
    expect(fieldCapabilitiesFromGrants('Customer', 'phone', grants)).toEqual({
      canRead: false,
      canEdit: false,
      canCreate: false,
    });
  });

  it('object read without write cannot create or edit even with FLS edit', () => {
    expect(
      fieldCapabilitiesFromGrants('Customer', 'email', [
        'customers:read',
        'customers.email:read',
        'customers.email:edit',
      ]),
    ).toEqual({ canRead: true, canEdit: false, canCreate: false });
  });

  it('edit implies read on FLS', () => {
    const grants = ['customers:read', 'customers:create', 'customers:edit', 'customers.Name:edit'];
    expect(fieldCapabilitiesFromGrants('Customer', 'Name', grants)).toMatchObject({
      canRead: true,
      canEdit: true,
      canCreate: true,
    });
  });

  it('matches Name__c grants against payload Name', () => {
    const grants = [
      'project:read',
      'project:create', 'project:edit',
      'project.Name__c:read',
    ];
    expect(fieldCapabilitiesFromGrants('Project__c', 'Name', grants)).toEqual({
      canRead: true,
      canEdit: false,
      canCreate: true,
    });
  });
});
