// @vitest-environment jsdom
// modal-no-description: tests intentionally exercise both described and un-described cases
// ---------------------------------------------------------------------------
// ConfirmDialog.refactor.test.tsx — PR6 (UX-004 + A11Y-004)
//
// Verifies that ConfirmDialog has been refactored to a thin wrapper around
// the canonical Modal component. Specifically:
//   - Renders inside the canonical Modal panel (data-testid="modal-shell-panel")
//   - Title is rendered by Modal at text-xl (not the legacy text-xs uppercase)
//   - description prop is wired through to Modal's aria-describedby
//   - destructive prop applies red styling to the confirm button
//   - Focus trap is delegated to Modal (no separate keyboard handler in CD)
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import Modal from '@/core/components/ui/Modal';

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  if (document.activeElement && document.activeElement !== document.body) {
    (document.activeElement as HTMLElement).blur();
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ConfirmDialog wraps canonical Modal (UX-004)', () => {
  it('(UX-004.a) renders inside canonical Modal panel (data-testid="modal-shell-panel")', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar registro"
        message="¿Eliminar este registro?"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    // ConfirmDialog wraps Modal, so the Modal panel testid must be present.
    expect(screen.getByTestId('modal-shell-panel')).toBeTruthy();
    expect(screen.getByTestId('modal-shell-root')).toBeTruthy();
    expect(screen.getByTestId('modal-shell-backdrop')).toBeTruthy();
  });

  it('(UX-004.b) title is rendered by Modal at text-xl (no legacy text-xs uppercase header)', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar registro"
        message="¿Eliminar este registro?"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog');
    const titleId = dialog.getAttribute('aria-labelledby')!;
    const titleEl = document.getElementById(titleId);
    expect(titleEl).toBeTruthy();
    expect(titleEl!.textContent).toBe('Eliminar registro');
    // Modal renders the title with text-xl + font-semibold.
    expect(titleEl!.className).toContain('text-xl');
    // The legacy "text-xs font-bold uppercase tracking-wider" header style
    // must be gone.
    expect(titleEl!.className).not.toContain('uppercase');
  });

  it('(UX-004.c) does NOT render a separate fixed-position backdrop of its own', () => {
    // Old ConfirmDialog used a single fixed-inset-z-50 wrapper; Modal uses
    // its own z-[100] shell. There must be exactly one role="dialog".
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const dialogs = screen.queryAllByRole('dialog');
    expect(dialogs.length).toBe(1);
  });

  it('(UX-004.d) close (X) button delegates to Modal\'s onClose', () => {
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /cerrar/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('(UX-004.e) description prop is forwarded to Modal\'s aria-describedby', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar registro"
        description="Acción destructiva, no se puede deshacer."
        message="¿Eliminar este registro?"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog');
    const describedBy = dialog.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const node = document.getElementById(describedBy!);
    expect(node).toBeTruthy();
    expect(node!.textContent).toBe('Acción destructiva, no se puede deshacer.');
  });

  it('(UX-004.f) description is optional — dialog still renders without it', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-describedby')).toBeNull();
  });

  it('(UX-004.g) message body is rendered inside the modal body region', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar registro"
        message="¿Eliminar este registro? Podrás restaurarlo."
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const body = screen.getByTestId('modal-shell-body');
    expect(body.textContent).toContain('¿Eliminar este registro? Podrás restaurarlo.');
  });

  it('(UX-004.h) confirm + cancel buttons are rendered', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
        confirmLabel="Eliminar"
        cancelLabel="Cancelar"
      />,
    );

    expect(screen.getByRole('button', { name: 'Eliminar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeTruthy();
  });
});

describe('ConfirmDialog destructive styling (UX-004)', () => {
  it('(UX-004.i) destructive=true → confirm button uses the danger colour', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar"
        message="¿Eliminar?"
        onConfirm={() => {}}
        onCancel={() => {}}
        destructive
      />,
    );

    const confirmBtn = screen.getByRole('button', { name: /confirmar/i });
    expect(confirmBtn.className).toMatch(/bg-status-danger/);
  });

  it('(UX-004.j) destructive=false (default) → confirm button uses primary background (not red)', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Confirmar"
        message="¿Confirmar?"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const confirmBtn = screen.getByRole('button', { name: /confirmar/i });
    expect(confirmBtn.className).not.toMatch(/bg-status-danger/);
  });

  it('(UX-004.k) destructive=true with explicit labels → confirm button still applies red', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar"
        message="x"
        onConfirm={() => {}}
        onCancel={() => {}}
        destructive
        confirmLabel="Eliminar"
        cancelLabel="Cancelar"
      />,
    );

    const confirmBtn = screen.getByRole('button', { name: 'Eliminar' });
    expect(confirmBtn.className).toMatch(/bg-status-danger/);
    const cancelBtn = screen.getByRole('button', { name: 'Cancelar' });
    expect(cancelBtn.className).not.toMatch(/bg-status-danger/);
  });
});

describe('ConfirmDialog focus trap delegated to Modal (A11Y-004)', () => {
  it('(A11Y-004.a) Cancel + Confirm buttons are inside Modal\'s panel so the Tab trap reaches them', () => {
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const panel = screen.getByTestId('modal-shell-panel');
    const cancelBtn = screen.getByRole('button', { name: /cancelar/i });
    const confirmBtn = screen.getByRole('button', { name: /confirmar/i });
    expect(panel.contains(cancelBtn)).toBe(true);
    expect(panel.contains(confirmBtn)).toBe(true);
  });

  it('(A11Y-004.b) ConfirmDialog does NOT install its own keydown listener for Escape (Modal owns it)', () => {
    // Modal already calls onClose on Escape. If ConfirmDialog also installed
    // its own handler it would double-fire. We assert by observing that a
    // single Escape press invokes onClose exactly once.
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('(A11Y-004.c) onCancel handler is wired to the Cancel button', () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('(A11Y-004.d) onConfirm handler is wired to the Confirm button', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /confirmar/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('ConfirmDialog chrome snapshot vs Modal (UX-004)', () => {
  it('(UX-004.e) chrome elements (panel border/title size) match canonical Modal', () => {
    // Render ConfirmDialog and a bare Modal with the same title/description
    // and verify they share the same panel testid + the same title styling.
    function Bare() {
      return (
        <Modal
          open
          onClose={() => {}}
          title="Confirmar"
          description="Confirmá la acción."
        >
          <div>content</div>
        </Modal>
      );
    }
    function Wrapped() {
      return (
        <ConfirmDialog
          open
          onClose={() => {}}
          title="Confirmar"
          description="Confirmá la acción."
          message="content"
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      );
    }

    cleanup();
    const { unmount: u1 } = render(<Bare />);
    const barePanel = screen.getByTestId('modal-shell-panel');
    const bareTitle = barePanel.querySelector('h2')!;
    u1();

    cleanup();
    const { unmount: u2 } = render(<Wrapped />);
    const wrappedPanel = screen.getByTestId('modal-shell-panel');
    const wrappedTitle = wrappedPanel.querySelector('h2')!;
    u2();

    // Both panels should be the same component instance (data-testid matches).
    expect(wrappedPanel.getAttribute('data-testid')).toBe('modal-shell-panel');
    // Title styling should match (Modal's text-xl + font-semibold).
    expect(wrappedTitle.className).toBe(bareTitle.className);
    expect(wrappedTitle.textContent).toBe(bareTitle.textContent);
  });
});

describe('ConfirmDialog rendering lifecycle', () => {
  it('(life-1) renders nothing when open=false', () => {
    render(
      <ConfirmDialog
        open={false}
        onClose={() => {}}
        title="x"
        message="y"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(life-2) preserves data-testid="confirm-dialog" for legacy test selectors', () => {
    // EntityActionsMenu.delete-confirm.test.tsx locates the dialog via this
    // testid; the refactor must not silently drop it.
    render(
      <ConfirmDialog
        open
        onClose={() => {}}
        title="Eliminar registro"
        message="x"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByTestId('confirm-dialog')).toBeTruthy();
    // The confirm button must still be findable inside that wrapper.
    const wrapper = screen.getByTestId('confirm-dialog');
    const confirmBtn = Array.from(wrapper.querySelectorAll('button')).find(
      (b) => b.textContent === 'Confirmar',
    );
    expect(confirmBtn).toBeTruthy();
  });
});
