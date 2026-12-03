// @vitest-environment jsdom
// Light coverage for TabPlaceholder — the user-facing "página en
// construcción" card shown for tabs whose real content is not yet
// implemented. We only check the user-visible contracts here; the
// appName/tabKey/componentKey props are accepted for backward compat
// but intentionally not rendered (per the component's docstring).
//
// Contracts exercised:
//   (a) Renders the "Página en construcción" heading.
//   (b) Renders a description paragraph for the user.
//   (c) Contains the icon-circle element (rounded-full bg-primary-soft).
//   (d) Accepts the legacy props without crashing.

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import TabPlaceholder from '@/core/components/ui/TabPlaceholder';

afterEach(() => {
  cleanup();
});

describe('TabPlaceholder — empty/coming-soon card', () => {
  it('(a) renders the "Página en construcción" heading', () => {
    render(<TabPlaceholder />);

    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toBeTruthy();
    expect(heading.textContent).toBe('Página en construcción');
  });

  it('(b) renders a user-facing description paragraph', () => {
    render(<TabPlaceholder />);

    expect(
      screen.getByText(
        /Esta sección está reservada pero su contenido todavía no se implementó\./,
      ),
    ).toBeTruthy();
  });

  it('(c) contains the icon-circle element (rounded-full bg-primary-soft)', () => {
    const { container } = render(<TabPlaceholder />);

    // Find the inline-flex icon wrapper.
    const iconWrap = container.querySelector(
      'div.inline-flex.items-center.justify-center',
    );
    expect(iconWrap).toBeTruthy();
    expect(iconWrap!.className).toContain('rounded-full');
    expect(iconWrap!.className).toContain('bg-primary-soft');

    // The icon wrapper contains an svg.
    const svg = iconWrap!.querySelector('svg');
    expect(svg).toBeTruthy();
  });

  it('(d) accepts the legacy props without crashing', () => {
    expect(() =>
      render(
        <TabPlaceholder appName="sellium" tabKey="overview" componentKey="OverviewPage" />,
      ),
    ).not.toThrow();

    // The legacy props must NOT leak into the rendered output.
    expect(screen.queryByText(/sellium/)).toBeNull();
    expect(screen.queryByText(/overview/i)).toBeNull();
    expect(screen.queryByText(/OverviewPage/)).toBeNull();
  });
});