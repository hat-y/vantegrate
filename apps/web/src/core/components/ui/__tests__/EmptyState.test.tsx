// @vitest-environment jsdom
// Unit coverage for EmptyState — the centered card shown when a list has
// no rows (used by ResponsiveTable when rows=[], and directly on the
// comparator/results page when no comparables match the filter).
// Contracts exercised:
//
//   (a) Renders the title text.
//   (b) Renders the description when provided.
//   (c) Renders a custom icon when provided (replaces the default).
//   (d) Renders the default icon circle when no icon is provided.
//   (e) Renders the action slot when provided.
//   (f) The root container carries the surface+border+rounded card classes.
//
// We use raw DOM queries because @testing-library/jest-dom is not installed.

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import EmptyState from '@/core/components/ui/EmptyState';

afterEach(() => {
  cleanup();
});

function renderEmpty(props: Partial<React.ComponentProps<typeof EmptyState>> = {}) {
  return render(<EmptyState title="Sin resultados" {...props} />);
}

describe('EmptyState — centered card with default icon + optional slots', () => {
  it('(a) renders the title text', () => {
    renderEmpty({ title: 'Sin clientes en este filtro.' });

    // The title is rendered as an h3.
    const heading = screen.getByRole('heading', { level: 3 });
    expect(heading).toBeTruthy();
    expect(heading.textContent).toBe('Sin clientes en este filtro.');
  });

  it('(b) renders the description when provided', () => {
    renderEmpty({
      title: 'Sin coincidencias',
      description: 'Probá con otro filtro o agregá un nuevo cliente.',
    });

    // The description is rendered as a <p>.
    const descriptions = document.querySelectorAll('p');
    const match = Array.from(descriptions).find(
      (el) => el.textContent === 'Probá con otro filtro o agregá un nuevo cliente.',
    );
    expect(match).toBeTruthy();
  });

  it('(c) renders a custom icon when provided (replaces the default)', () => {
    renderEmpty({
      title: 'Sin chats',
      icon: (
        <div data-testid="custom-icon" aria-hidden>
          custom-svg
        </div>
      ),
    });

    expect(screen.getByTestId('custom-icon')).toBeTruthy();

    // The default icon uses an <svg> inside a circle-bg div. Make sure
    // exactly one icon-like element exists in the root.
    const root = screen.getByRole('status');
    const svgs = root.querySelectorAll('svg');
    expect(svgs).toHaveLength(0); // the custom icon replaced the default svg
  });

  it('(d) renders the default icon circle when no icon is provided', () => {
    renderEmpty({ title: 'Vacío' });

    const root = screen.getByRole('status');
    // Default icon: a circle-bg div with an inline <svg> inside.
    const svgs = root.querySelectorAll('svg');
    expect(svgs.length).toBeGreaterThan(0);

    // The svg renders a circle (cx=12, cy=12, r=3).
    const circle = root.querySelector('svg circle');
    expect(circle).toBeTruthy();
    expect(circle!.getAttribute('cx')).toBe('12');
    expect(circle!.getAttribute('cy')).toBe('12');
    expect(circle!.getAttribute('r')).toBe('3');
  });

  it('(e) renders the action slot when provided', () => {
    renderEmpty({
      title: 'Sin pedidos',
      action: (
        <button type="button" data-testid="empty-action">
          Crear pedido
        </button>
      ),
    });

    expect(screen.getByTestId('empty-action')).toBeTruthy();
    expect(screen.getByText('Crear pedido')).toBeTruthy();
  });

  it('(f) the root container carries the surface+border+rounded card classes', () => {
    const { container } = renderEmpty({ title: 'Sin resultados' });

    // The component marks the root with role="status".
    const root = screen.getByRole('status');
    expect(root).toBeTruthy();

    expect(root.className).toContain('bg-surface');
    expect(root.className).toContain('border');
    expect(root.className).toContain('border-border-subtle');
    expect(root.className).toContain('rounded-lg');

    // And the root is rendered inside the React tree (sanity check).
    expect(container.contains(root)).toBe(true);
  });
});