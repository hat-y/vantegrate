// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntitySuccessBanner.test.tsx — unit coverage for the post-create /
// post-edit success banner.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';

const mockReplace = vi.fn();
const mockPush = vi.fn();
const mockPrefetch = vi.fn();
let mockPathname: string | null = '/sellium/customers/rec-1';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
    prefetch: mockPrefetch,
  }),
  usePathname: () => mockPathname,
}));

import EntitySuccessBanner from '../EntitySuccessBanner';

describe('EntitySuccessBanner', () => {
  beforeEach(() => {
    mockReplace.mockReset();
    mockPush.mockReset();
    mockPrefetch.mockReset();
    mockPathname = '/sellium/customers/rec-1';
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('renders a status banner with role="status" and aria-live="polite"', () => {
    render(<EntitySuccessBanner label="Alice" />);

    const banner = screen.getByRole('status');
    expect(banner).toBeTruthy();
    expect(banner.getAttribute('aria-live')).toBe('polite');
    expect(banner.getAttribute('data-testid')).toBe('entity-success-banner');
    expect(banner.className).toContain('bg-status-success-soft');
    expect(banner.className).toContain('text-status-success');
  });

  it('renders "Listo. Se guardó «<label>»" with the provided label', () => {
    render(<EntitySuccessBanner label="ACME Corp" />);

    const banner = screen.getByRole('status');
    expect(banner.textContent).toBe('Listo. Se guardó «ACME Corp».');
  });

  it('renders the record id when the label fallback is used', () => {
    render(<EntitySuccessBanner label="rec-42" />);
    expect(screen.getByRole('status').textContent).toBe('Listo. Se guardó «rec-42».');
  });

  it('calls router.replace once on mount to drop ?fresh=1', () => {
    mockPathname = '/sellium/customers/rec-1';
    render(<EntitySuccessBanner label="Alice" />);

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/sellium/customers/rec-1', {
      scroll: false,
    });
  });
});
