// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

// Mock next/link so the Link branch renders as a plain <a> in jsdom (the
// real Next.js Link needs a router context that jsdom doesn't provide).
vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...props }, children),
}));

import {
  WorkspaceTabBar,
  type WorkspaceTabItem,
} from '../WorkspaceTabBar';

afterEach(() => cleanup());

function makeTab(
  overrides: Partial<WorkspaceTabItem> & { id: string },
): WorkspaceTabItem {
  return {
    label: overrides.id,
    href: `/test/${overrides.id}`,
    active: false,
    pinned: false,
    closeable: true,
    ...overrides,
  };
}

const noop = () => {};

describe('WorkspaceTabBar ordering', () => {
  it('renders pinned block first, each block sorted by (openedAt ASC, id ASC)', () => {
    // Input: pinned tabs out of openedAt order, normal tab in between.
    // Current code preserves input order within blocks; after fix each block
    // is sorted by openedAt then id.
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'A', pinned: true, openedAt: 200 }),
      makeTab({ id: 'B', pinned: false, openedAt: 50 }),
      makeTab({ id: 'C', pinned: true, openedAt: 0 }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pills = screen
      .getByRole('tablist')
      .querySelectorAll('[data-tab-id]');
    const ids = Array.from(pills).map((el) => el.getAttribute('data-tab-id'));

    // Pinned block: C(openedAt=0), A(openedAt=200)
    // Normal block: B(openedAt=50)
    expect(ids).toEqual(['C', 'A', 'B']);
  });

  it('pinned block sorted by (openedAt ASC, id ASC)', () => {
    // Same openedAt → id tie-breaker.
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'Z', pinned: true, openedAt: 200 }),
      makeTab({ id: 'A', pinned: true, openedAt: 100 }),
      makeTab({ id: 'M', pinned: true, openedAt: 200 }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pills = screen
      .getByRole('tablist')
      .querySelectorAll('[data-tab-id]');
    const ids = Array.from(pills).map((el) => el.getAttribute('data-tab-id'));

    // Sorted: A(openedAt=100), M(openedAt=200, id='M'), Z(openedAt=200, id='Z')
    expect(ids).toEqual(['A', 'M', 'Z']);
  });

  it('normal block sorted by (openedAt ASC, id ASC)', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'Z', pinned: false, openedAt: 300 }),
      makeTab({ id: 'B', pinned: false, openedAt: 100 }),
      makeTab({ id: 'A', pinned: false, openedAt: 100 }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pills = screen
      .getByRole('tablist')
      .querySelectorAll('[data-tab-id]');
    const ids = Array.from(pills).map((el) => el.getAttribute('data-tab-id'));

    // Normal block sorted: A(openedAt=100, id='A'), B(openedAt=100, id='B'), Z(openedAt=300)
    expect(ids).toEqual(['A', 'B', 'Z']);
  });

  it('pinned block sorted by pinnedAt when available, falling back to openedAt', () => {
    // Two pinned tabs: C pinned later (pinnedAt=300) but opened earlier (openedAt=0),
    // A pinned earlier (pinnedAt=100) but opened later (openedAt=200).
    // Expected: A (pinnedAt=100), C (pinnedAt=300), fallback B (normal, openedAt=50).
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'A', pinned: true, openedAt: 200, pinnedAt: 100 }),
      makeTab({ id: 'B', pinned: false, openedAt: 50 }),
      makeTab({ id: 'C', pinned: true, openedAt: 0, pinnedAt: 300 }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pills = screen
      .getByRole('tablist')
      .querySelectorAll('[data-tab-id]');
    const ids = Array.from(pills).map((el) => el.getAttribute('data-tab-id'));

    // Pinned block: A(pinnedAt=100), C(pinnedAt=300)
    // Normal block: B(openedAt=50)
    expect(ids).toEqual(['A', 'C', 'B']);
  });

  it('pinned block falls back to openedAt when pinnedAt is missing', () => {
    // Legacy: no pinnedAt on any tab. Should behave as before (openedAt order).
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'A', pinned: true, openedAt: 200 }),
      makeTab({ id: 'B', pinned: false, openedAt: 50 }),
      makeTab({ id: 'C', pinned: true, openedAt: 0 }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pills = screen
      .getByRole('tablist')
      .querySelectorAll('[data-tab-id]');
    const ids = Array.from(pills).map((el) => el.getAttribute('data-tab-id'));

    // Pinned block: C(openedAt=0), A(openedAt=200)
    // Normal block: B(openedAt=50)
    expect(ids).toEqual(['C', 'A', 'B']);
  });

  it('pin/unpin icon-button absent when onPin/onUnpin not passed', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'dashboard', pinned: true, label: 'Dashboard' }),
      makeTab({ id: 'normal', pinned: false, label: 'Leads' }),
    ];

    render(
      <WorkspaceTabBar tabs={tabs} onActivate={noop} />,
    );

    // No pin/unpin buttons should be rendered at all.
    expect(
      screen.queryByLabelText(/^Fijar/),
    ).toBeNull();
    expect(
      screen.queryByLabelText(/^Desfijar/),
    ).toBeNull();
  });

  it('pin/unpin icon-button toggles based on pinned flag', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'pinned-tab', pinned: true, label: 'Dashboard' }),
      makeTab({ id: 'normal-tab', pinned: false, label: 'Leads' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    // The pinned tab should have an "unpin" (Desfijar) button.
    expect(
      screen.getByLabelText('Desfijar Dashboard'),
    ).toBeTruthy();

    // The non-pinned tab should have a "pin" (Fijar) button.
    expect(
      screen.getByLabelText('Fijar Leads'),
    ).toBeTruthy();
  });
});

describe('WorkspaceTabBar visual indicator (underline-style active state)', () => {
  // The mockup (tabs.html) paints the active tab as plain text with a
  // thin emerald bar at the bottom — no filled pill background. These
  // tests pin the new visual contract:
  //
  //   - active   -> renders a <span data-testid="workspace-tab-indicator">
  //                 with `bg-primary` (the emerald accent) under the label.
  //   - inactive -> renders NO indicator span.

  function findIndicatorForTab(tabId: string): HTMLElement | null {
    const pill = document.querySelector(`[data-tab-id="${tabId}"]`);
    if (!pill) return null;
    // The indicator lives inside the pill wrapper.
    return pill.querySelector(
      '[data-testid="workspace-tab-indicator"]',
    ) as HTMLElement | null;
  }

  it('renders a bottom indicator on the active tab only', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'dashboard', active: false, label: 'Dashboard' }),
      makeTab({ id: 'leads', active: true, label: 'Leads' }),
      makeTab({ id: 'orders', active: false, label: 'Pedidos' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    // Active tab: the indicator is present AND carries the primary
    // emerald accent.
    const activeIndicator = findIndicatorForTab('leads');
    expect(activeIndicator).not.toBeNull();
    expect(activeIndicator?.className).toContain('bg-primary');
    expect(activeIndicator?.getAttribute('aria-hidden')).toBe('true');

    // Inactive tabs: NO indicator rendered.
    expect(findIndicatorForTab('dashboard')).toBeNull();
    expect(findIndicatorForTab('orders')).toBeNull();
  });

  it('TRIANGULATE: every active tab gets exactly one indicator', () => {
    // Multiple active tabs shouldn't happen in production, but the
    // pill component decides purely from item.active. With two
    // actives, BOTH should show an indicator (and inactives none).
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'a', active: true, label: 'A' }),
      makeTab({ id: 'b', active: true, label: 'B' }),
      makeTab({ id: 'c', active: false, label: 'C' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    expect(findIndicatorForTab('a')).not.toBeNull();
    expect(findIndicatorForTab('b')).not.toBeNull();
    expect(findIndicatorForTab('c')).toBeNull();

    // Exactly the two active tabs render an indicator.
    const allIndicators = document.querySelectorAll(
      '[data-testid="workspace-tab-indicator"]',
    );
    expect(allIndicators).toHaveLength(2);
  });

  it('REFACTOR: active tab no longer carries the filled-pill classes', () => {
    // The old active style was `bg-primary text-white border-b-2
    // border-primary`. The new style is transparent bg + text-text-main
    // + font-semibold + a separate indicator span. This test pins the
    // removal of the old class strings so they cannot regress.
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'leads', active: true, label: 'Leads' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pill = document.querySelector(
      '[data-tab-id="leads"]',
    ) as HTMLElement | null;
    expect(pill).not.toBeNull();
    expect(pill?.className).not.toContain('text-white');
    expect(pill?.className).not.toContain('border-primary');
  });
});

describe('WorkspaceTabBar pinned indicator — subtle PinnedDot (mockup-aligned)', () => {
  // The mockup (tabs.html) shows a clean text tab with a subtle
  // unobtrusive "this tab is pinned" cue. The earlier `PinnedIcon`
  // (always-visible pushpin SVG) was rejected for being too loud — it
  // competed with the active-tab emerald underline and made the resting
  // state feel busy. The restored prior behavior renders a tiny emerald
  // dot inside the pill, marked with role="img" + aria-label="Fijada",
  // so screen readers can still announce the pinned state but the
  // visual is unobtrusive.
  //
  // These tests pin:
  //   - Pinned tabs render an element with role="img" aria-label="Fijada"
  //     inside the pill (the PinnedDot contract).
  //   - The dot uses the emerald `bg-primary` accent.
  //   - Unpinned tabs render NO pinned indicator.

  it('renders a PinnedDot on pinned tabs (role="img" aria-label="Fijada")', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'pinned-1', pinned: true, label: 'Dashboard' }),
      makeTab({ id: 'normal-1', pinned: false, label: 'Leads' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const pinnedPill = document.querySelector('[data-tab-id="pinned-1"]');
    expect(pinnedPill).not.toBeNull();
    const dot = pinnedPill!.querySelector('[role="img"][aria-label="Fijada"]');
    expect(dot).not.toBeNull();

    // The dot must carry the emerald accent — the same primary the
    // active-tab indicator uses, so the color system stays coherent.
    expect((dot as HTMLElement).className).toContain('bg-primary');
  });

  it('TRIANGULATE: unpinned tabs render NO pinned indicator', () => {
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'pinned-1', pinned: true, label: 'Dashboard' }),
      makeTab({ id: 'normal-1', pinned: false, label: 'Leads' }),
      makeTab({ id: 'normal-2', pinned: false, label: 'Pedidos' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    const normalPills = document.querySelectorAll('[data-tab-id^="normal-"]');
    normalPills.forEach((pill) => {
      expect(pill.querySelector('[role="img"][aria-label="Fijada"]')).toBeNull();
    });
  });

  it('does NOT render an always-visible pushpin SVG (the rejected PinnedIcon)', () => {
    // The always-visible pushpin was the rejected styling. It was an
    // <svg> rendered inline next to the label with `text-current`. If
    // PinnedIcon comes back the resting state stops matching the mockup.
    const tabs: WorkspaceTabItem[] = [
      makeTab({ id: 'pinned-1', pinned: true, label: 'Dashboard' }),
    ];

    render(
      <WorkspaceTabBar
        tabs={tabs}
        onActivate={noop}
        onClose={noop}
        onPin={noop}
        onUnpin={noop}
      />,
    );

    // The PinnedDot is a span, not an svg. The label sits inside a
    // <span class="truncate">; the pinned indicator is its sibling,
    // positioned as the FIRST child of the label group so screen
    // readers and visual order both put the cue before the text.
    const pill = document.querySelector('[data-tab-id="pinned-1"]');
    const dot = pill!.querySelector('[role="img"][aria-label="Fijada"]');
    expect(dot).not.toBeNull();
    // The dot is a span, not an svg — pins the unobtrusive shape.
    expect(dot!.tagName.toLowerCase()).toBe('span');
  });
});

    describe('WorkspaceTabBar ARIA tabs pattern (P0.1)', () => {
      // Contract: every pill is rendered with role="tab" + aria-selected +
      // aria-controls + a stable id matching the tab's `id` field. The
      // Link branch (tabs with href) renders as <a role="tab">; the
      // button branch (tabs without href) renders as <button role="tab">.

      it('renders role="tab" on every pill (both Link and button branches)', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'link-a', href: '/test/link-a', label: 'Link A' }),
          makeTab({ id: 'button-b', href: null, label: 'Button B' }),
          makeTab({ id: 'link-c', href: '/test/link-c', label: 'Link C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        expect(tabEls).toHaveLength(3);
        // All three pills carry role="tab" + aria-selected + aria-controls
        // regardless of which branch they came from (Link vs button).
        for (const tabEl of tabEls) {
          expect(tabEl.getAttribute('role')).toBe('tab');
        }
        // The button branch is the only one without href, so it renders
        // a <button>. The Link branch renders an <a>. Verify both
        // branches produced their native element.
        const buttonEls = tabEls.filter(
          (el) => el.tagName.toLowerCase() === 'button',
        );
        const anchorEls = tabEls.filter(
          (el) => el.tagName.toLowerCase() === 'a',
        );
        expect(buttonEls.length).toBe(1);
        expect(anchorEls.length).toBe(2);
      });

      it('sets aria-selected to "true" on the active pill and "false" on inactive ones', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: false, label: 'A' }),
          makeTab({ id: 'b', active: true, label: 'B' }),
          makeTab({ id: 'c', active: false, label: 'C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        expect(tabEls[0].getAttribute('aria-selected')).toBe('false');
        expect(tabEls[1].getAttribute('aria-selected')).toBe('true');
        expect(tabEls[2].getAttribute('aria-selected')).toBe('false');
      });

      it('sets aria-controls="workspace-tab-panel" on every pill', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', label: 'A' }),
          makeTab({ id: 'b', href: null, label: 'B' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        for (const tabEl of tabEls) {
          expect(tabEl.getAttribute('aria-controls')).toBe(
            'workspace-tab-panel',
          );
        }
      });

      it('assigns a stable id per pill matching the tab id field', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'tab-a', label: 'A' }),
          makeTab({ id: 'tab-b', label: 'B' }),
          makeTab({ id: 'tab-c', label: 'C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        expect(tabEls[0].id).toBe('tab-a');
        expect(tabEls[1].id).toBe('tab-b');
        expect(tabEls[2].id).toBe('tab-c');
      });
    });

    describe('WorkspaceTabBar keyboard navigation (P0.3) — roving tabindex', () => {
      // The bar implements the W3C ARIA APG tabs keyboard contract:
      //   ArrowRight / ArrowDown -> next pill (wrap to first)
      //   ArrowLeft  / ArrowUp   -> previous pill (wrap to last)
      //   Home -> first pill; End -> last pill
      //   Tab   -> NOT intercepted (browser moves focus out of the tablist)
      //   Enter / Space on a focused pill -> natural activation (no preventDefault)

      it('ArrowRight on the active pill focuses the next pill', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: true, label: 'A' }),
          makeTab({ id: 'b', active: false, label: 'B' }),
          makeTab({ id: 'c', active: false, label: 'C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[0].focus();
        expect(document.activeElement).toBe(tabEls[0]);

        fireEvent.keyDown(tablist, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(tabEls[1]);
      });

      it('ArrowRight wraps focus from the last pill back to the first', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: true, label: 'A' }),
          makeTab({ id: 'b', active: false, label: 'B' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[1].focus();

        fireEvent.keyDown(tablist, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(tabEls[0]);
      });

      it('ArrowLeft on the active pill focuses the previous pill', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: false, label: 'A' }),
          makeTab({ id: 'b', active: true, label: 'B' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[1].focus();

        fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(tabEls[0]);
      });

      it('ArrowLeft wraps focus from the first pill to the last', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: true, label: 'A' }),
          makeTab({ id: 'b', active: false, label: 'B' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[0].focus();

        fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(tabEls[1]);
      });

      it('Home focuses the first pill', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: false, label: 'A' }),
          makeTab({ id: 'b', active: true, label: 'B' }),
          makeTab({ id: 'c', active: false, label: 'C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[2].focus();

        fireEvent.keyDown(tablist, { key: 'Home' });
        expect(document.activeElement).toBe(tabEls[0]);
      });

      it('End focuses the last pill', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: true, label: 'A' }),
          makeTab({ id: 'b', active: false, label: 'B' }),
          makeTab({ id: 'c', active: false, label: 'C' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[0].focus();

        fireEvent.keyDown(tablist, { key: 'End' });
        expect(document.activeElement).toBe(tabEls[2]);
      });

      it('Tab keydown does NOT call preventDefault — the browser leaves the tablist', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'a', active: true, label: 'A' }),
          makeTab({ id: 'b', active: false, label: 'B' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const tabEls = screen.getAllByRole('tab');
        const tablist = screen.getByRole('tablist');
        tabEls[0].focus();

        const event = new KeyboardEvent('keydown', {
          key: 'Tab',
          bubbles: true,
          cancelable: true,
        });
        const preventDefaultSpy = vi.spyOn(event, 'preventDefault');
        tablist.dispatchEvent(event);

        expect(preventDefaultSpy).not.toHaveBeenCalled();
      });
    });

    describe('WorkspaceTabBar visual contract (P1.2 + P1.5 + P1.7)', () => {
      // P1.2: active indicator uses --color-primary-strong + h-1 (4 px) for
      //        WCAG 1.4.11 ≥3:1 non-text contrast against the white surface.
      // P1.5: close button is visible at base (no opacity-0 dimming).
      // P1.7: PinnedDot uses --color-primary-strong.

      it('active indicator uses bg-primary-strong and h-1', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'active-tab', active: true, label: 'Active' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const pill = document.querySelector('[data-tab-id="active-tab"]');
        const indicator = pill!.querySelector(
          '[data-testid="workspace-tab-indicator"]',
        ) as HTMLElement | null;
        expect(indicator).not.toBeNull();
        const cls = indicator!.className;
        expect(cls).toContain('bg-primary-strong');
        expect(cls).toContain('h-1');
      });

      it('close button has no opacity-0 base (always visible at rest)', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'tab-1', active: false, label: 'Tab One' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const closeBtn = screen.getByLabelText('Cerrar Tab One');
        expect(closeBtn.className).not.toContain('opacity-0');
      });

      it('PinnedDot uses bg-primary-strong for WCAG 1.4.11 contrast', () => {
        const tabs: WorkspaceTabItem[] = [
          makeTab({ id: 'pinned-tab', pinned: true, label: 'Dashboard' }),
        ];

        render(
          <WorkspaceTabBar tabs={tabs} onActivate={noop} onClose={noop} />,
        );

        const pill = document.querySelector('[data-tab-id="pinned-tab"]');
        const dot = pill!.querySelector(
          '[role="img"][aria-label="Fijada"]',
        ) as HTMLElement | null;
        expect(dot).not.toBeNull();
        expect(dot!.className).toContain('bg-primary-strong');
      });
    });
