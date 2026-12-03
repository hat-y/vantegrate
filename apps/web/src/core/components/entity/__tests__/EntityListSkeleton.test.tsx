// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityListSkeleton.test.tsx — visual smoke for the first-paint skeleton.
//
// Bug context: the previous skeleton painted 5 full row bars + a wide toolbar
// chrome that never matched the actual table density. Operators reported a
// perceived "tarda en cargar" bug (long first paint, with chrome that looked
// like 5 rows were about to appear). The skeleton is the only thing visible
// while the RSC fan-out resolves, so its fidelity and weight directly shape
// the perceived loading time.
//
// Contract:
//   - Skeleton exposes `data-testid="entity-list-skeleton"` with `aria-busy`.
//   - It paints a small, faithful preview (header chrome + 3 row bars), not
//     a sprawling block.
//   - Header row has 4-6 placeholder cells (representative of the typical
//     MAX_PRIMARY_COLUMNS=6 default), giving the eye anchoring shape.
//   - 3 row bars (not 5+) — enough to suggest "table is loading" without
//     implying more rows than the user is likely to see on first paint.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import EntityListSkeleton from '../EntityListSkeleton';

describe('EntityListSkeleton', () => {
  it('exposes the aria-busy contract used by RouteLoading', () => {
    render(<EntityListSkeleton />);
    const skeleton = screen.getByTestId('entity-list-skeleton');
    expect(skeleton.getAttribute('aria-busy')).toBe('true');
  });

  it('paints exactly 3 row placeholders (not 5+ — was too dense)', () => {
    const { container } = render(<EntityListSkeleton />);
    // Mark row placeholders explicitly so the contract is enforceable.
    const rows = container.querySelectorAll('[data-testid="entity-list-row-skeleton"]');
    expect(rows.length).toBe(3);
  });

  it('anchors first paint with header column placeholders (no naked chrome)', () => {
    const { container } = render(<EntityListSkeleton />);
    // Header has 5 placeholder cells (4 typical fields + Acciones),
    // matching how a real listing table reads on its first paint.
    const headerCells = container.querySelectorAll('[data-testid="entity-list-header-cell-skeleton"]');
    expect(headerCells.length).toBe(5);
  });
});
