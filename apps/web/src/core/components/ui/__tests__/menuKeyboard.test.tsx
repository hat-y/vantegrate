// @vitest-environment jsdom
//
// Every menu: arrows, Home/End, Escape back to the button, Tab leaves.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import EntityActionsMenu from '@/core/components/entity/EntityActionsMenu';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { SuiteBarIcons } from '@/core/components/ui/SuiteBarIcons';
import { UserProfileDropdown } from '@/core/components/ui/UserProfileDropdown';
import { ToastProvider } from '@/core/components/ui/Toast';
import { TabsProvider } from '@/core/tabs/TabsProvider';
import { TABS_CONFIG } from '@/core/tabs-config';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

afterEach(cleanup);

const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const focused = () => document.activeElement?.textContent;

const actions = (onEdit: () => void) => (
  <ToastProvider>
    <PermissionProvider value={{ apiName: 'Customer', profile: 'admin', canRead: true, canCreate: true, canEdit: true, canDelete: true, grants: [] }}>
      <EntityActionsMenu apiName="Customer" recordId="r1" onEdit={onEdit} />
    </PermissionProvider>
  </ToastProvider>
);

describe.each([
  ['acciones de una fila', () => actions(vi.fn()), 'Acciones', ['Editar', 'Eliminar']],
  [
    'cuenta',
    () => (
      <TabsProvider config={TABS_CONFIG}>
        <UserProfileDropdown username="Ana" permissionSetLabel="Ventas" canManageSetup />
      </TabsProvider>
    ),
    'Cuenta de Ana, Ventas',
    ['Mi perfil', 'Configuración', 'Cerrar sesión'],
  ],
  ['configuración', () => <SuiteBarIcons />, 'Configuración', ['Configuración', 'AyudaPróximamente']],
] as const)('menú de %s', (_name, ui, button, items) => {
  const open = () => {
    render(ui());
    const trigger = screen.getByRole('button', { name: button });
    trigger.focus();
    fireEvent.click(trigger);
    return trigger;
  };

  it('entra al primero y se recorre con flechas, Inicio y Fin', () => {
    open();
    expect(focused()).toBe(items[0]);
    press('ArrowDown');
    expect(focused()).toBe(items[1]);
    press('End');
    expect(focused()).toBe(items.at(-1));
    press('ArrowDown');
    expect(focused()).toBe(items[0]);
    press('ArrowUp');
    expect(focused()).toBe(items.at(-1));
    press('Home');
    expect(focused()).toBe(items[0]);
  });

  it('Escape cierra y devuelve el foco al botón', () => {
    const trigger = open();
    press('Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Tab cierra y sigue desde el botón', () => {
    const trigger = open();
    press('Tab');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('las flechas abren desde el botón, abajo en el primero y arriba en el último', () => {
    render(ui());
    const trigger = screen.getByRole('button', { name: button });
    trigger.focus();
    press('ArrowUp');
    expect(focused()).toBe(items.at(-1));
    press('Escape');
    press('ArrowDown');
    expect(focused()).toBe(items[0]);
  });
});

it('después de «Editar» el foco queda en el botón de la fila', () => {
  const onEdit = vi.fn();
  render(actions(onEdit));
  const trigger = screen.getByRole('button', { name: 'Acciones' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
  expect(onEdit).toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
});
