// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PermissionBoundary from '../PermissionBoundary';
import type { ResolvedTablePermissions } from '@/custom/lib/permissions/types';

const allowed: ResolvedTablePermissions = {
  apiName: 'Customer',
  canRead: true,
  canCreate: true,
  canEdit: true,
  canDelete: true,
  profile: 'admin',
  grants: [],
};

const denied: ResolvedTablePermissions = {
  apiName: 'Customer',
  canRead: false,
  canCreate: false,
  canEdit: false,
  canDelete: false,
  profile: 'user',
  grants: [],
};

describe('PermissionBoundary', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders children when capability is present and mode is hide', () => {
    render(
      <PermissionBoundary
        capability="read"
        table="Customer"
        permissions={allowed}
        mode="hide"
      >
        <div data-testid="gated">ok</div>
      </PermissionBoundary>,
    );

    expect(screen.getByTestId('gated')).toBeTruthy();
    expect(screen.queryByTestId('permission-empty-state')).toBeNull();
  });

  it('renders fallback and does not mount children when capability is missing', () => {
    render(
      <PermissionBoundary
        capability="read"
        table="Customer"
        permissions={denied}
        mode="hide"
      >
        <div data-testid="gated">ok</div>
      </PermissionBoundary>,
    );

    expect(screen.queryByTestId('gated')).toBeNull();
    expect(screen.getByTestId('permission-empty-state')).toBeTruthy();
    expect(screen.getByText(/perfil actual \(user\)/i)).toBeTruthy();
  });

  it('renders children with aria-disabled when mode is disable and capability missing', () => {
    render(
      <PermissionBoundary
        capability="edit"
        table="Customer"
        permissions={denied}
        mode="disable"
      >
        <button type="button" data-testid="gated">
          Editar
        </button>
      </PermissionBoundary>,
    );

    const wrapper = screen.getByTestId('permission-boundary-disabled');
    expect(wrapper.getAttribute('aria-disabled')).toBe('true');
    expect(wrapper.className).toMatch(/pointer-events-none/);
    expect(screen.getByTestId('gated')).toBeTruthy();
  });
});
