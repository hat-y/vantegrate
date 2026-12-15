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

describe('UserProfileDropdown Mi perfil entry', () => {
  it('links every user, admin or not, to Mi perfil, then Cerrar sesión, with no password entry', () => {
    for (const canManageSetup of [true, false]) {
      render(<UserProfileDropdown username="Ana" profile="user" canManageSetup={canManageSetup} />);
      open();
      const mine = screen.getByRole('menuitem', { name: 'Mi perfil' });
      expect(mine.getAttribute('href')).toBe('/account');
      expect(mine.getAttribute('aria-disabled')).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Cambiar contraseña' })).toBeNull();
      const names = screen.getAllByRole('menuitem').map((m) => m.textContent?.trim());
      expect(names[0]).toBe('Mi perfil');
      expect(names[names.length - 1]).toBe('Cerrar sesión');
      cleanup();
    }
  });
});

describe('UserProfileDropdown name and role', () => {
  it('shows the name and, below it, the main permission set of /me instead of the profile key', () => {
    render(
      <UserProfileDropdown
        username="Facundo Gayoso"
        profile="admin"
        permissionSetLabel="Operador"
        canManageSetup={false}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Cuenta de Facundo Gayoso, Operador' });
    const [name, role] = Array.from(trigger.querySelectorAll('span')).map((s) => s.textContent);
    expect([name, role]).toEqual(['Facundo Gayoso', 'Operador']);
    expect(trigger.textContent).not.toContain('Administrador');
  });

  it('without a permission set it says «Sin conjunto de permisos», never the hierarchy profile', () => {
    render(<UserProfileDropdown username="Ana" profile="admin" permissionSetLabel={null} canManageSetup />);
    expect(screen.getByRole('button', { name: 'Cuenta de Ana, Sin conjunto de permisos' })).toBeTruthy();
    cleanup();
    render(<UserProfileDropdown username="Ana" profile="admin" canManageSetup />);
    expect(screen.getByRole('button', { name: 'Cuenta de Ana, Sin conjunto de permisos' })).toBeTruthy();
  });
});
