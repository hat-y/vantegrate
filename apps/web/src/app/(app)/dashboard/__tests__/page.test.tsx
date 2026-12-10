// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

import LegacyDashboardRedirect from '../page';

describe('/dashboard (old bookmarks of the removed fake dashboard)', () => {
  it('redirects to the landing route, which picks the app', () => {
    expect(() => LegacyDashboardRedirect()).toThrow('REDIRECT:/inicio');
  });
});
