// @vitest-environment jsdom
// modal-no-description: tests intentionally exercise the un-described case
// ---------------------------------------------------------------------------
// Modal.test.tsx — unit tests for the reusable Modal used by the
// entity create/edit flows.
//
// Contracts:
//   (a) Renders nothing when open=false.
//   (b) Renders dialog with aria-modal, aria-labelledby, and a close button
//       when open=true.
//   (c) Close on Escape.
//   (d) Close on backdrop click.
//   (e) Body scroll lock toggles document.body.style.overflow.
//   (f) Focus moves to first focusable inside the modal body on open.
//   (g) size prop maps to Tailwind max-w-* class.
//   (h) On close, focus returns to the trigger that opened the modal.
// ---------------------------------------------------------------------------

import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import Modal from '@/core/components/ui/Modal';

interface HarnessProps {
  initialOpen?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  children?: React.ReactNode;
}

function Harness({
  initialOpen = false,
  size,
  children,
}: HarnessProps) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="modal-trigger"
      >
        Open
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Test title"
        size={size}
      >
        {children ?? (
          <>
            <button type="button" data-testid="modal-first-button">
              First focusable
            </button>
            <button type="button" data-testid="modal-second-button">
              Second focusable
            </button>
          </>
        )}
      </Modal>
    </div>
  );
}

beforeEach(() => {
  document.body.innerHTML = '';
  if (document.body.style.overflow !== '') {
    document.body.style.overflow = '';
  }
  if (document.activeElement && document.activeElement !== document.body) {
    (document.activeElement as HTMLElement).blur();
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Modal', () => {
  it('(a) renders nothing when open=false', () => {
    const { container } = render(<Harness initialOpen={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('(b) renders dialog with aria attributes and a close button when open=true', () => {
    render(<Harness initialOpen />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();

    // Title is rendered with id matching aria-labelledby.
    const titleId = dialog.getAttribute('aria-labelledby');
    const title = document.getElementById(titleId!);
    expect(title).toBeTruthy();
    expect(title!.textContent).toBe('Test title');

    // Close (X) button is present.
    expect(screen.getByRole('button', { name: /cerrar/i })).toBeTruthy();
  });

  it('(c) closes on Escape', () => {
    render(<Harness initialOpen />);
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(d) closes on backdrop click', () => {
    const { container } = render(<Harness initialOpen />);

    const dialog = screen.getByRole('dialog');
    // The backdrop is a separate element from the panel; clicking the
    // dialog wrapper (which is the outer fixed-position container)
    // simulates a backdrop click that is NOT inside the panel.
    fireEvent.click(dialog);

    expect(screen.queryByRole('dialog')).toBeNull();
    // Sanity: the test container is cleaned up after the dialog closes.
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('(e) toggles body scroll lock while open', () => {
    // First, with the modal closed, body overflow is untouched.
    const { unmount } = render(<Harness initialOpen={false} />);
    expect(document.body.style.overflow).not.toBe('hidden');

    // Unmount the closed modal (no-op for body), then mount an OPEN one
    // and verify body.style.overflow becomes 'hidden'.
    unmount();
    expect(document.body.style.overflow).not.toBe('hidden');

    const { unmount: unmount2 } = render(<Harness initialOpen />);
    expect(document.body.style.overflow).toBe('hidden');

    // Unmounting the open modal restores the previous overflow value
    // (empty string in the default case).
    unmount2();
    expect(document.body.style.overflow).not.toBe('hidden');
  });

  it('(f) moves focus to first focusable inside the modal on open', async () => {
    render(<Harness initialOpen={false} />);
    const trigger = screen.getByTestId('modal-trigger');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);

    // Yield to the microtask that schedules focus.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const first = screen.getByTestId('modal-first-button');
    expect(document.activeElement).toBe(first);
  });

  it('(g) size prop maps to Tailwind max-w class', () => {
    function OpenWithSize({ sz }: { sz: 'sm' | 'md' | 'lg' | 'xl' }) {
      return (
        <Modal open onClose={() => {}} title="x" size={sz}>
          <button>btn</button>
        </Modal>
      );
    }

    cleanup();
    const { unmount } = render(<OpenWithSize sz="sm" />);
    let dialog = screen.getByRole('dialog');
    let panel = dialog.querySelector('[role="dialog"] > div:not([data-testid])') as HTMLElement | null
      ?? dialog.querySelector('div.bg-surface') as HTMLElement | null
      ?? dialog.querySelector('div') as HTMLElement | null;
    // The panel is the element with bg-surface class.
    panel = dialog.querySelector('div.bg-surface') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.className).toContain('max-w-md');
    unmount();

    cleanup();
    render(<OpenWithSize sz="md" />);
    dialog = screen.getByRole('dialog');
    panel = dialog.querySelector('div.bg-surface') as HTMLElement;
    expect(panel.className).toContain('max-w-2xl');

    cleanup();
    render(<OpenWithSize sz="lg" />);
    dialog = screen.getByRole('dialog');
    panel = dialog.querySelector('div.bg-surface') as HTMLElement;
    expect(panel.className).toContain('max-w-4xl');

    cleanup();
    render(<OpenWithSize sz="xl" />);
    dialog = screen.getByRole('dialog');
    panel = dialog.querySelector('div.bg-surface') as HTMLElement;
    expect(panel.className).toContain('max-w-6xl');
  });

  it('(h) returns focus to the trigger when closed', async () => {
    render(<Harness initialOpen={false} />);
    const trigger = screen.getByTestId('modal-trigger');
    trigger.focus();
    fireEvent.click(trigger);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.activeElement).toBe(screen.getByTestId('modal-first-button'));

    // Close via the X button.
    fireEvent.click(screen.getByRole('button', { name: /cerrar/i }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.activeElement).toBe(trigger);
  });

  // Triangulate: clicking INSIDE the panel must NOT close the modal.
  // The panel and backdrop are separate elements, and the panel
  // stopPropagation is a belt-and-suspenders guarantee.
  it('(i) clicking inside the panel does NOT close the modal', () => {
    const onClose = vi.fn();
    function PanelHarness() {
      return (
        <Modal open onClose={onClose} title="x">
          <button data-testid="inside-button">Inside</button>
        </Modal>
      );
    }
    render(<PanelHarness />);

    fireEvent.click(screen.getByTestId('inside-button'));
    expect(onClose).not.toHaveBeenCalled();
    // The dialog is still mounted.
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  // Triangulate: when `open` flips from true to false, the modal unmounts
  // and body scroll lock is released.
  it('(j) closing via prop flip unmounts the dialog and restores body scroll', () => {
    function ToggleHarness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button data-testid="close-prop" onClick={() => setOpen(false)}>
            close
          </button>
          <Modal open={open} onClose={() => {}} title="x">
            <button>btn</button>
          </Modal>
        </>
      );
    }
    render(<ToggleHarness />);

    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(screen.getByTestId('close-prop'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).not.toBe('hidden');
  });
});

// ---------------------------------------------------------------------------
// FE-001 / A11Y-003 — description prop + title size bump.
// ---------------------------------------------------------------------------

describe('Modal description prop (FE-001 / A11Y-003)', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('(FE-001.a) wires aria-describedby when description is provided', () => {
    render(
      <Modal
        open
        onClose={() => {}}
        title="Crear pedido"
        description="Creá un pedido nuevo en la lista activa."
      >
        <button>x</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    const describedBy = dialog.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const node = document.getElementById(describedBy!);
    expect(node).toBeTruthy();
    expect(node!.textContent).toBe('Creá un pedido nuevo en la lista activa.');
    expect(node!.className).toContain('text-sm');
  });

  it('(FE-001.b) omits aria-describedby when description is undefined', () => {
    render(
      <Modal open onClose={() => {}} title="x">
        <button>x</button>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-describedby')).toBeNull();
  });

  it('(FE-001.c) renders the description paragraph below the title', () => {
    render(
      <Modal
        open
        onClose={() => {}}
        title="Crear pedido"
        description="Texto auxiliar"
      >
        <button>x</button>
      </Modal>,
    );
    const title = screen.getByRole('heading', { level: 2 });
    const desc = screen.getByText('Texto auxiliar');
    expect(title).toBeTruthy();
    expect(desc).toBeTruthy();
    // Title must precede description in source order.
    expect(
      title.compareDocumentPosition(desc) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('(A11Y-003) title class is bumped to text-xl', () => {
    render(
      <Modal open onClose={() => {}} title="x">
        <button>x</button>
      </Modal>,
    );
    const title = screen.getByRole('heading', { level: 2 });
    expect(title).toBeTruthy();
    expect(title.className).toContain('text-xl');
    expect(title.className).not.toContain('text-base');
  });
});

describe('Modal mobileSheet', () => {
  afterEach(() => cleanup());
  const open = (extra: Partial<React.ComponentProps<typeof Modal>> = {}) =>
    render(
      <Modal open onClose={() => {}} title="T" description="D" footer={<button>Guardar</button>} {...extra}>
        <input aria-label="campo" />
      </Modal>,
    );

  it('adds the full-height sheet layout below 640px only when mobileSheet is set', () => {
    open({ mobileSheet: true });
    const panel = screen.getByTestId('modal-shell-panel');
    expect(panel.className).toContain('max-sm:h-dvh');
    expect(panel.className).toContain('max-sm:rounded-none');
    expect(panel.className).toContain('max-sm:max-w-none');
    expect(panel.className).toContain('motion-reduce:animate-none');
    expect(screen.getByTestId('modal-shell-root').getAttribute('data-mobile-sheet')).toBe('true');
    expect(panel.className).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  it('leaves the default modal untouched', () => {
    open();
    const panel = screen.getByTestId('modal-shell-panel');
    expect(panel.className).not.toContain('max-sm:');
    expect(panel.className).toBe(
      'relative flex w-full max-w-2xl mx-4 max-h-[calc(100dvh-3rem)] flex-col overflow-hidden bg-surface border border-border-subtle rounded-xl shadow-modal animate-modal-enter outline-none',
    );
    expect(screen.getByTestId('modal-shell-root').hasAttribute('data-mobile-sheet')).toBe(false);
  });

  it('keeps aria, description, Escape and the footer in the sheet', () => {
    const onClose = vi.fn();
    open({ mobileSheet: true, onClose });
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toBe('D');
    expect(screen.getByTestId('modal-shell-footer').textContent).toBe('Guardar');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Modal focus', () => {
  it('takes the focus even when its body has nothing to focus yet', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    render(
      <Modal open onClose={() => {}} title="T" description="D">
        <p>Cargando…</p>
      </Modal>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('modal-shell-close')));
    outside.remove();
  });
});
