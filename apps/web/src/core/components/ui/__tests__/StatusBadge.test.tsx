// @vitest-environment jsdom
// Unit coverage for StatusBadge — OS console chip (dashboard-aligned).

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import StatusBadge, { type StatusBadgeStatus } from '@/core/components/ui/StatusBadge';

afterEach(() => {
  cleanup();
});

describe('StatusBadge — semantic state chip', () => {
  const STATUS_PAIRS: Array<{
    status: StatusBadgeStatus;
    bgClass: string;
    textClass: string;
  }> = [
    { status: 'success', bgClass: 'bg-status-success-soft', textClass: 'text-status-success' },
    { status: 'warning', bgClass: 'bg-status-warning-soft', textClass: 'text-status-warning' },
    { status: 'danger', bgClass: 'bg-status-danger-soft', textClass: 'text-status-danger' },
    { status: 'info', bgClass: 'bg-status-info-soft', textClass: 'text-status-info' },
  ];

  for (const { status, bgClass, textClass } of STATUS_PAIRS) {
    it(`(a) renders the matching status classes for status="${status}"`, () => {
      const { container } = render(
        <StatusBadge status={status}>{status}</StatusBadge>,
      );

      const span = container.querySelector('span');
      expect(span).toBeTruthy();
      expect(span!.className).toContain(bgClass);
      expect(span!.className).toContain(textClass);
      expect(span!.className).toContain('border');
    });
  }

  it('(a2) renders primary (StatusPath-aligned) classes', () => {
    const { container } = render(
      <StatusBadge status="primary">activo</StatusBadge>,
    );
    const span = container.querySelector('span');
    expect(span!.className).toContain('bg-primary-soft');
    expect(span!.className).toContain('text-primary');
  });

  it('(b) renders OS-neutral classes when status="neutral"', () => {
    const { container } = render(
      <StatusBadge status="neutral">neutral</StatusBadge>,
    );

    const span = container.querySelector('span');
    expect(span).toBeTruthy();
    expect(span!.className).toContain('bg-surface-alt');
    expect(span!.className).toContain('text-text-muted');
  });

  it('(c) forwards the consumer-supplied className (appended, not replaced)', () => {
    const { container } = render(
      <StatusBadge status="success" className="ml-2">
        ok
      </StatusBadge>,
    );

    const span = container.querySelector('span');
    expect(span).toBeTruthy();
    expect(span!.className).toContain('bg-status-success-soft');
    expect(span!.className).toContain('ml-2');
  });

  it('(d) renders children content inside the chip', () => {
    render(<StatusBadge status="info">42 pending</StatusBadge>);

    expect(screen.getByText('42 pending')).toBeTruthy();
  });

  it('(e) uses console chip shape (rounded-md), not rounded-full pills', () => {
    const { container } = render(<StatusBadge status="success">ok</StatusBadge>);
    const span = container.querySelector('span');
    expect(span!.className).toContain('rounded-md');
    expect(span!.className).not.toContain('rounded-full');
  });

  it('(f) aria-label override is forwarded when provided', () => {
    render(
      <StatusBadge status="danger" aria-label="Stock crítico">
        low
      </StatusBadge>,
    );
    expect(screen.getByLabelText('Stock crítico')).toBeTruthy();
  });
});
