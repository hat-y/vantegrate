// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  PermissionProvider,
  fieldAccessFromContext,
  usePermissions,
  type PermissionContextValue,
} from '../PermissionProvider';

function Probe() {
  const perms = usePermissions();
  return (
    <div
      data-testid="probe"
      data-api={perms.apiName}
      data-edit={String(perms.canEdit)}
      data-profile={perms.profile}
    />
  );
}

const baseValue: PermissionContextValue = {
  apiName: 'Customer',
  canRead: true,
  canCreate: true,
  canEdit: true,
  canDelete: false,
  profile: 'admin',
};

describe('PermissionProvider', () => {
  afterEach(() => {
    cleanup();
  });

  it('provides the value to usePermissions', () => {
    render(
      <PermissionProvider value={baseValue}>
        <Probe />
      </PermissionProvider>,
    );

    const probe = screen.getByTestId('probe');
    expect(probe.getAttribute('data-api')).toBe('Customer');
    expect(probe.getAttribute('data-edit')).toBe('true');
    expect(probe.getAttribute('data-profile')).toBe('admin');
  });

  it('throws when usePermissions is used outside the provider', () => {
    expect(() => render(<Probe />)).toThrow(
      /usePermissions must be used inside PermissionProvider/,
    );
  });

  it('re-renders children when the value changes', () => {
    const { rerender } = render(
      <PermissionProvider value={baseValue}>
        <Probe />
      </PermissionProvider>,
    );

    expect(screen.getByTestId('probe').getAttribute('data-edit')).toBe('true');

    rerender(
      <PermissionProvider value={{ ...baseValue, canEdit: false }}>
        <Probe />
      </PermissionProvider>,
    );

    expect(screen.getByTestId('probe').getAttribute('data-edit')).toBe('false');
  });

  it('field access fails closed when the context carries no field grants', () => {
    const closed = { canRead: false, canEdit: false, canCreate: false };
    expect(fieldAccessFromContext(baseValue, 'email')).toEqual(closed);
    expect(fieldAccessFromContext({ ...baseValue, grants: [] }, 'email')).toEqual(closed);
  });

  it('field access follows the field grants of the context', () => {
    const grants = ['customers:read', 'customers:edit', 'customers.email:edit'];
    expect(fieldAccessFromContext({ ...baseValue, grants }, 'email')).toEqual({
      canRead: true,
      canEdit: true,
      canCreate: false,
    });
  });
});
