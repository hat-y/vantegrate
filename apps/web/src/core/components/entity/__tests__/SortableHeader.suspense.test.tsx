// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// SortableHeader.suspense.test.tsx — regression test for the visual "sort
// doesn't work / columns disappear" bug.
//
// In Next.js 16, `useSearchParams()` inside a Client Component suspends during
// SSR until the route's search params are known. We previously wrapped the
// `<SortableHeader>` children of EntityList in `<Suspense fallback={null}>`
// inside a `<tr>`, which:
//   1. Rendered NO `<th>` columns in the SSR HTML (table looked empty).
//   2. Produced hydration mismatches once React reconciled after streaming.
//   3. Did a flash-to-null on every `router.refresh()` driven re-render.
//
// The expected behaviour is: even when `useSearchParams()` suspends, the
// header row keeps the correct number of `<th>` cells (label + neutral icon)
// so the user sees a stable column structure on first paint. The interactive
// sort affordance appears on hydration.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import React, { Suspense } from 'react';

// In this file, force `useSearchParams` to mimic Next.js 16's SSR behavior:
// throw a never-resolving Promise so React renders the closest Suspense
// fallback during the first pass.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => {
    // React suspends on a thrown promise; the rule set does not forbid it.
    throw new Promise(() => {}); // never resolves → Suspense fallback shows (React suspends on thrown promises)
  },
}));

import SortableHeader from '../SortableHeader';

beforeEach(() => {
  cleanup();
});

describe('SortableHeader under Suspense (Next 16 SSR-style)', () => {
  it('renders a non-null <th> when useSearchParams suspends (no naked null fallback)', () => {
    render(
      <table>
        <thead>
          <tr>
            <Suspense fallback={null}>
              <SortableHeader
                fieldApiName="Name"
                label="Nombre"
                fieldId="f-1"
                objectApiName="Customer"
              />
            </Suspense>
          </tr>
        </thead>
      </table>,
    );

    // The header row must contain AT LEAST one <th>. If we render `null`
    // (the previous behaviour), there will be ZERO <th> elements here.
    const ths = document.querySelectorAll('th');
    expect(ths.length).toBeGreaterThanOrEqual(1);
    // And that <th> must be in the same row as the parent (not orphaned).
    const parentTr = ths[0]?.parentElement;
    expect(parentTr?.tagName.toLowerCase()).toBe('tr');
  });

  it('keeps the column LABEL visible while sorting is hydrating', () => {
    render(
      <table>
        <thead>
          <tr>
            <Suspense fallback={null}>
              <SortableHeader
                fieldApiName="Name"
                label="Nombre"
                fieldId="f-1"
                objectApiName="Customer"
              />
            </Suspense>
          </tr>
        </thead>
      </table>,
    );

    // The label "Nombre" must survive the suspension — it is the user's
    // anchor for which column is which. A `null` fallback loses it.
    expect(screen.queryByText('Nombre')).toBeTruthy();
  });

  it('does not produce a `<th>` nested in a `<div>` during SSR suspension', () => {
    // This is the second half of the hydration error observed in the suite
    // ("In HTML, <th> cannot be a child of <div>"). The fallback must keep
    // the document structure valid: a `<th>` lives inside `<tr>`, never
    // wrapped in an extra `<div>`.
    const { container } = render(
      <table>
        <thead>
          <tr>
            <Suspense fallback={null}>
              <SortableHeader
                fieldApiName="Name"
                label="Nombre"
                fieldId="f-1"
                objectApiName="Customer"
              />
            </Suspense>
          </tr>
        </thead>
      </table>,
    );

    const ths = Array.from(container.querySelectorAll('th'));
    expect(ths.length).toBeGreaterThanOrEqual(1);
    for (const th of ths) {
      // parent of <th> must be <tr> (allowed by spec)
      expect(th.parentElement?.tagName.toLowerCase()).toBe('tr');
      // grand-parent must be <thead>
      expect(th.parentElement?.parentElement?.tagName.toLowerCase()).toBe('thead');
    }
  });
});
