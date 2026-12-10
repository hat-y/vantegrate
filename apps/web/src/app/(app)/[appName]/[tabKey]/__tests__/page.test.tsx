import { describe, expect, it, vi, beforeEach } from 'vitest';

const { FooPage } = vi.hoisted(() => ({ FooPage: () => null }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: () => ({ value: 'valid-token' }),
  }),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn().mockReturnValue({ profile: 'user' }),
}));

vi.mock('@/core/auth/requireAppAccess', () => ({
  assertAppAccessOrRedirect: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/custom/components/navigation/customNavigation', () => ({
  resolveCustomNavigation: vi.fn(),
}));

vi.mock('@/core/registry/registry.custom', () => ({
  mergedRegistry: { FooPage },
  bindEntityScreen: vi.fn(),
}));

import TabPlaceholder from '@/core/components/ui/TabPlaceholder';
import { resolveCustomNavigation } from '@/custom/components/navigation/customNavigation';
import DynamicPage from '../page';

const navMock = resolveCustomNavigation as unknown as ReturnType<typeof vi.fn>;

function app(tabSlugs: string[]) {
  return {
    ID: 'app-sales',
    NAME: 'sales',
    LABEL: 'Sales',
    ICON: null,
    SORT_ORDER: 1,
    tabs: tabSlugs.map((slug, i) => ({
      ID: `tab-${slug}`,
      APP_ID: 'app-sales',
      LABEL: slug,
      COMPONENT_KEY: 'FooPage',
      SORT_ORDER: i,
      SLUG: slug,
    })),
  };
}

async function render(appName: string, tabKey: string) {
  return DynamicPage({ params: Promise.resolve({ appName, tabKey }) });
}

describe('(app)/[appName]/[tabKey] page — backend navigation is the authority', () => {
  beforeEach(() => {
    navMock.mockReset();
  });

  it('renders TabPlaceholder when the returned app lacks the requested tab', async () => {
    navMock.mockResolvedValue([app(['other'])]);
    const el = (await render('sales', 'foo')) as React.ReactElement;
    expect(el.type).toBe(TabPlaceholder);
  });

  it('renders the tab component when the navigation contains the tab', async () => {
    navMock.mockResolvedValue([app(['foo'])]);
    const el = (await render('sales', 'foo')) as React.ReactElement;
    expect(el.type).toBe(FooPage);
  });

  it('renders TabPlaceholder when the navigation is empty', async () => {
    navMock.mockResolvedValue([]);
    const el = (await render('sales', 'foo')) as React.ReactElement;
    expect(el.type).toBe(TabPlaceholder);
  });
});
