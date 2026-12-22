// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetNavigationStore } from '@/core/navigation/navigationStore';
import { MobileAppsDrawer } from '../MobileAppsDrawer';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {} }) }));
vi.mock('@/core/tabs/useTabs', () => ({ useTabs: () => ({ state: { tabs: [] } }) }));

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

describe('MobileAppsDrawer load failure', () => {
  it('offers to load the apps again', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<MobileAppsDrawer open onClose={() => {}} canManageSetup={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
