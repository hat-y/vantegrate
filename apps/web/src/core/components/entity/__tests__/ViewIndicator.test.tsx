// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// ViewIndicator.test.tsx — exercises each status + the 403 banner (PR3b WU-7).
//
// REQ-FE-VIEW-004 (text reflects status).
// REQ-FE-VIEW-005 (banner + retry on 403).
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ViewIndicator from '../ViewIndicator';

function textOf(testid: string): string {
  return screen.getByTestId(testid).textContent ?? '';
}

describe('ViewIndicator', () => {
  it('renders nothing when status=idle', () => {
    const { container } = render(<ViewIndicator status="idle" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders "Guardando…" with a spinner when status=saving', () => {
    render(<ViewIndicator status="saving" />);
    const el = screen.getByTestId('view-indicator');
    expect(el.getAttribute('data-status')).toBe('saving');
    expect(textOf('view-indicator')).toContain('Guardando');
  });

  it('renders "Guardado" with a check when status=saved', () => {
    cleanup();
    render(<ViewIndicator status="saved" />);
    const el = screen.getByTestId('view-indicator');
    expect(el.getAttribute('data-status')).toBe('saved');
    expect(textOf('view-indicator')).toContain('Guardado');
  });

  it('renders "Error al guardar" with a Reintentar button on error', () => {
    cleanup();
    const onRetry = vi.fn();
    render(<ViewIndicator status="error" onRetry={onRetry} />);
    const el = screen.getByTestId('view-indicator');
    expect(el.getAttribute('data-status')).toBe('error');
    expect(textOf('view-indicator')).toContain('Error al guardar');
    const btn = screen.getByTestId('view-indicator-retry');
    fireEvent.click(btn);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders the forbidden banner when banner="forbidden"', () => {
    cleanup();
    const onRetry = vi.fn();
    render(<ViewIndicator status="error" banner="forbidden" onRetry={onRetry} />);
    const banner = screen.getByTestId('view-indicator-banner');
    expect(banner.textContent ?? '').toContain('pertenece a otra cuenta');
    const btn = screen.getByTestId('view-indicator-retry');
    fireEvent.click(btn);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders English copy when locale="en"', () => {
    cleanup();
    render(<ViewIndicator status="saved" locale="en" />);
    expect(textOf('view-indicator')).toContain('Saved');
  });

  it('does NOT render a retry button when onRetry is omitted (error)', () => {
    cleanup();
    render(<ViewIndicator status="error" />);
    expect(screen.queryByTestId('view-indicator-retry')).toBeNull();
  });
});
