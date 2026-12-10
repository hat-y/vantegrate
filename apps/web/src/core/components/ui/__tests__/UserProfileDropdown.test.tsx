// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...props }, children),
}));
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => async () => {} }));

import { UserProfileDropdown } from '../UserProfileDropdown';

afterEach(() => cleanup());

const open = () => fireEvent.click(screen.getByRole('button', { name: /Cuenta de/ }));

describe('UserProfileDropdown Setup link', () => {
  it('shows Configuración -> /setup with setup:manage, whatever the profile label says', () => {
    render(<UserProfileDropdown username="Ana" profile="viewer" canManageSetup />);
    open();
    expect(screen.getByRole('menuitem', { name: 'Configuración' }).getAttribute('href')).toBe('/setup');
  });

  it('hides Configuración without setup:manage even when the profile is "admin"', () => {
    render(<UserProfileDropdown username="Ana" profile="admin" canManageSetup={false} />);
    open();
    expect(screen.queryByRole('menuitem', { name: 'Configuración' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Cerrar sesión' })).toBeTruthy();
  });
});

describe('UserProfileDropdown password entry', () => {
  it('links every user, admin or not, to the change password page', () => {
    for (const canManageSetup of [true, false]) {
      render(<UserProfileDropdown username="Ana" profile="user" canManageSetup={canManageSetup} />);
      open();
      expect(
        screen.getByRole('menuitem', { name: 'Cambiar contraseña' }).getAttribute('href'),
      ).toBe('/account/password');
      cleanup();
    }
  });
});
