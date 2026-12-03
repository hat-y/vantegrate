// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SuiteBarIcons } from '@/core/components/ui/SuiteBarIcons';

afterEach(() => cleanup());

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => React.createElement('a', { href, ...props }, children),
}));

describe('SuiteBarIcons — Setup gear in the suite bar', () => {
  it('renders a visible Configuración trigger', () => {
    render(<SuiteBarIcons />);

    const trigger = screen.getByTestId('suite-bar-setup');
    expect(trigger).toBeTruthy();
    expect(trigger.getAttribute('aria-label')).toBe('Configuración');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the menu with a deep link to /setup', () => {
    render(<SuiteBarIcons />);

    fireEvent.click(screen.getByTestId('suite-bar-setup'));

    expect(screen.getByTestId('suite-bar-setup').getAttribute('aria-expanded')).toBe(
      'true',
    );
    const item = screen.getByRole('menuitem', { name: 'Configuración' });
    expect(item.getAttribute('href')).toBe('/setup');
  });
});
