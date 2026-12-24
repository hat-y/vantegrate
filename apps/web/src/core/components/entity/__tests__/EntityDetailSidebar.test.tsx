// @vitest-environment jsdom
// sellium-records L34: the system times are written with a 24-hour clock, in the platform's zone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import EntityDetailSidebar from '../EntityDetailSidebar';

afterEach(cleanup);

describe('«Información del sistema»', () => {
  it('writes the evening as the evening, wherever the machine is', () => {
    vi.stubEnv('TZ', 'UTC');
    render(
      <EntityDetailSidebar
        record={{ createdAt: '2026-12-23T23:43:00.000Z', updatedAt: '2026-12-24T03:05:00.000Z' } as never}
      />,
    );
    const text = screen.getByTestId('entity-detail-sidebar').textContent;
    expect(text).toContain('23/12/2026, 20:43');
    expect(text).toContain('24/12/2026, 00:05');
    vi.unstubAllEnvs();
  });
});
