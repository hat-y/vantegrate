// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { SinAplicaciones } from './SinAplicaciones';

afterEach(() => cleanup());

describe('SinAplicaciones', () => {
  it('tells a regular user to ask the administrator, without a Configuración button', () => {
    render(<SinAplicaciones canManageSetup={false} />);
    expect(screen.getByText('Tu empresa todavía no tiene aplicaciones habilitadas')).toBeTruthy();
    expect(screen.getByText('Pedile al administrador que habilite una aplicación.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Ir a Configuración' })).toBeNull();
  });

  it('gives admins a button to Configuración', () => {
    render(<SinAplicaciones canManageSetup />);
    expect(screen.getByRole('link', { name: 'Ir a Configuración' }).getAttribute('href')).toBe('/setup');
  });
});
