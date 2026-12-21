import { describe, expect, it } from 'vitest';
import {
  fieldApiNameVariants,
  fieldCapabilitiesFromGrants,
} from '../fieldCapabilitiesFromGrants';

describe('fieldApiNameVariants', () => {
  it('pairs stored __c with payload base', () => {
    expect(fieldApiNameVariants('Name__c')).toEqual(['Name__c', 'Name']);
    expect(fieldApiNameVariants('Name')).toEqual(['Name', 'Name__c']);
  });
});

describe('fieldCapabilitiesFromGrants', () => {
  it('fails closed when the resource has no field grants, whatever the object grants', () => {
    expect(
      fieldCapabilitiesFromGrants('Customer', 'email', [
        'customers:read',
        'customers:create',
        'customers:edit',
      ]),
    ).toEqual({ canRead: false, canEdit: false, canCreate: false });
  });

  it('fails closed with no grants at all', () => {
    expect(fieldCapabilitiesFromGrants('Customer', 'email', [])).toEqual({
      canRead: false,
      canEdit: false,
      canCreate: false,
    });
  });

  it('keeps Name readable with object read and no field grant, but never writable', () => {
    const grants = ['customers:read', 'customers:create', 'customers:edit'];
    expect(fieldCapabilitiesFromGrants('Customer', 'Name', grants)).toEqual({
      canRead: true,
      canEdit: false,
      canCreate: false,
    });
    expect(fieldCapabilitiesFromGrants('Project__c', 'Name__c', ['project:read'])).toEqual({
      canRead: true,
      canEdit: false,
      canCreate: false,
    });
  });

  it('keeps Name hidden without the object read', () => {
    expect(fieldCapabilitiesFromGrants('Customer', 'Name', ['customers.Name:read'])).toEqual({
      canRead: false,
      canEdit: false,
      canCreate: false,
    });
  });

  it('keeps orderNumber readable only on Order', () => {
    const grants = ['orders:read', 'customers:read'];
    expect(fieldCapabilitiesFromGrants('Order', 'orderNumber', grants)).toEqual({
      canRead: true,
      canEdit: false,
      canCreate: false,
    });
    expect(fieldCapabilitiesFromGrants('Customer', 'orderNumber', grants).canRead).toBe(false);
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
      canCreate: false,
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

  it('a read-only field cannot be written on create either (the server asks edit)', () => {
    expect(
      fieldCapabilitiesFromGrants('Customer', 'phone', [
        'customers:read',
        'customers:create',
        'customers.phone:read',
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
      canCreate: false,
    });
  });
});
