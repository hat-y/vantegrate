// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityActionsMenu.pointerdown.test.tsx — OBJ-POLISH-UX-003.
//
// Regression: the outside-click handler used `document.addEventListener('mousedown', ...)`
// which never fires on touch devices (the browser fires `pointerdown` first,
// then synthesizes mouse events that some browsers skip on touch).
// The menu stayed open after a tap outside on iOS / Android.
//
// Fix: listen for `pointerdown` (handles mouse + touch + pen uniformly).
// The trigger button still responds to `onClick` (which the browser fires
// after pointerdown→pointerup→click), so this is safe for click flows too.
//
// RED:  the menu does NOT close on `pointerdown` outside (still mousedown).
// GREEN: the menu DOES close on `pointerdown` outside after the fix.
// ---------------------------------------------------------------------------

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import {
  PermissionProvider,
  type PermissionContextValue,
} from '../PermissionProvider';

const deleteEntity = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('../DeleteEntityButton.actions', () => ({
  deleteEntity,
}));

const { default: EntityActionsMenu } = await import('../EntityActionsMenu');

const ALL_ALLOWED: PermissionContextValue = {
  apiName: 'Customer',
  canRead: true,
  canCreate: true,
  canEdit: true,
  canDelete: true,
  profile: 'admin',
};

function renderMenu() {
  return render(
    <ToastProvider>
      <PermissionProvider value={ALL_ALLOWED}>
        <EntityActionsMenu
          apiName="Customer"
          recordId="rec-1"
          onEdit={() => undefined}
        />
      </PermissionProvider>
    </ToastProvider>,
  );
}

function openMenu() {
  fireEvent.click(screen.getByTestId('entity-actions-trigger'));
  // Menu opens; the dropdown is portalled into document.body.
  expect(screen.getByTestId('entity-actions-dropdown')).toBeTruthy();
}

describe('EntityActionsMenu — outside click closes on pointerdown (UX-003)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deleteEntity.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('closes the menu when a pointerdown event fires outside the menu', () => {
    renderMenu();
    openMenu();

    // Simulate a pointer tap outside the menu (e.g. the page background).
    // jsdom does NOT synthesize pointerdown from fireEvent.click, so firing
    // it explicitly is the only way to assert the listener is on the
    // pointerdown event and not (only) on mousedown.
    fireEvent.pointerDown(document.body);

    expect(screen.queryByTestId('entity-actions-dropdown')).toBeNull();
  });

  it('does NOT close the menu when pointerdown fires inside the menu root', () => {
    renderMenu();
    openMenu();

    const inside = screen.getByTestId('entity-actions-edit');
    fireEvent.pointerDown(inside);

    expect(screen.queryByTestId('entity-actions-dropdown')).toBeTruthy();
  });
});
