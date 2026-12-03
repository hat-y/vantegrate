// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

afterEach(() => cleanup());

// Mock useTabs
const mockTabs = {
  state: {
    tabs: [
      {
        id: 'tab-1',
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'LeadsPage',
        label: 'Leads',
        pinned: false,
        openedAt: 100,
        lastAccessedAt: 200,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
      {
        id: 'tab-pinned',
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
    ],
    activeTabId: 'tab-1',
    capModalPending: null as import('@/core/tabs/types').Tab | null,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  },
  dispatch: vi.fn(),
  openTabOrFocus: vi.fn(),
  closeTab: vi.fn(),
  pinTab: vi.fn(),
  unpinTab: vi.fn(),
  activateTab: vi.fn(),
  reopenLastClosed: vi.fn(),
  clear: vi.fn(),
  hydrate: vi.fn(),
};

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => mockTabs,
}));

describe('CapFullModal mount', () => {
  it('RED: state.capModalPending set → modal role=dialog present', async () => {
    // Set capModalPending to trigger modal rendering
    mockTabs.state.capModalPending = {
      id: 'candidate',
      label: 'Orders',
      kind: 'route-resolved',
      appName: 'sellium',
      tabSlug: 'orders',
      componentKey: 'OrdersPage',
      pinned: false,
      openedAt: 300,
      lastAccessedAt: 300,
      membershipVersion: { counter: 1, actorId: 'test' },
    };

    // Require the component fresh after setting the mock state
    const { CapFullModalMount } = await import(
      '@/custom/components/tabs/CapFullModalMount'
    );

    render(React.createElement(CapFullModalMount));

    // The modal should render with role="dialog"
    const dialog = screen.queryByRole('dialog');
    // RED: currently CapFullModalMount doesn't exist, so dialog should be null
    // After GREEN, dialog should be found.
    expect(dialog).toBeTruthy();
  });

  it('close-from-modal dispatches both closeTab and CAP_RESOLVED (REQ-WT-CAPMODAL-003 regression)', async () => {
    // Use a tab list where the first non-pinned tab can be closed.
    mockTabs.state.tabs = [
      {
        id: 'tab-seed-1',
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'seed-1',
        componentKey: 'Seed1Page',
        label: 'Seed 1',
        pinned: false,
        openedAt: 1,
        lastAccessedAt: 1,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
      {
        id: 'tab-pinned',
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
    ];
    mockTabs.state.capModalPending = {
      id: 'candidate',
      label: 'Orders',
      kind: 'route-resolved',
      appName: 'sellium',
      tabSlug: 'orders',
      componentKey: 'OrdersPage',
      pinned: false,
      openedAt: 300,
      lastAccessedAt: 300,
      membershipVersion: { counter: 1, actorId: 'test' },
    };
    mockTabs.closeTab = vi.fn();
    mockTabs.dispatch = vi.fn();

    const { CapFullModalMount } = await import(
      '@/custom/components/tabs/CapFullModalMount'
    );

    render(React.createElement(CapFullModalMount));

    const dialog = screen.queryByRole('dialog');
    if (!dialog) return; // Skip if component not mounted

    // Click the first "Cerrar" button on a non-pinned tab.
    const cerrarButtons = screen.getAllByText('Cerrar');
    expect(cerrarButtons.length).toBeGreaterThan(0);
    fireEvent.click(cerrarButtons[0]);

    // Both dispatches must fire from the close-from-modal handler:
    //   1. closeTab(id) — frees a slot
    //   2. dispatch({ type: 'CAP_RESOLVED' }) — clears capModalPending
    //      so the modal auto-dismisses without auto-opening the candidate.
    expect(mockTabs.closeTab).toHaveBeenCalledWith('tab-seed-1');
    expect(mockTabs.dispatch).toHaveBeenCalledWith({ type: 'CAP_RESOLVED' });
  });

  it('Escape closes the modal and clears the pending state', async () => {        mockTabs.state.capModalPending = {
          id: 'candidate',
          label: 'Orders',
          kind: 'route-resolved',
          appName: 'sellium',
          tabSlug: 'orders',
          componentKey: 'OrdersPage',
          pinned: false,
          openedAt: 300,
          lastAccessedAt: 300,
          membershipVersion: { counter: 1, actorId: 'test' },
        };

        const { CapFullModalMount } = await import(
          '@/custom/components/tabs/CapFullModalMount'
        );

        render(React.createElement(CapFullModalMount));

        const dialog = screen.queryByRole('dialog');
        if (!dialog) return; // Skip if component not mounted (RED)

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(mockTabs.dispatch).toHaveBeenCalledWith({ type: 'CAP_RESOLVED' });
      });
    });
