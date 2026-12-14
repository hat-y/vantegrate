// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import { metadata } from './page';

describe('/restablecer-contrasena page', () => {
  it('asks browsers not to send a Referer (the address carries the link token) and is not indexed', () => {
    expect(metadata.referrer).toBe('no-referrer');
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
