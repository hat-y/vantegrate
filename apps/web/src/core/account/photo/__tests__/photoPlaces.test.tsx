// @vitest-environment jsdom
// Where a person is shown, their photo is too: header, my profile, their page, lists and pickers.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AssignableUser } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/account',
  useSearchParams: () => new URLSearchParams(),
}));

// Logging out needs the tabs of the shell; nothing here logs out.
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => vi.fn() }));

import { UserProfileDropdown } from '@/core/components/ui/UserProfileDropdown';
import { AssignPeopleModal } from '@/core/setup/components/people/AssignPeopleModal';
import { UsersList } from '@/core/setup/components/users/UsersList';
import { UserDetail } from '@/core/setup/components/users/UserDetail';
import { ProfilePhoto } from '@/app/(app)/account/ProfilePhoto';

const PHOTO = '/api/v1/users/u1/photo?v=1';
const SRC = '/api/users/u1/photo?v=1';
const ANA: AssignableUser = {
  id: 'u1',
  email: 'ana@x.com',
  displayName: 'Ana Pérez',
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  photoUrl: PHOTO,
};
const BOTH = ['setup:manage', 'tool.user-photos:execute'];
let permissions: string[];

beforeEach(() => {
  permissions = BOTH;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/auth/me'
        ? new Response(JSON.stringify({ user: { email: 'admin@x.com', permissions } }))
        : new Response('{}', { status: 404 }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (node: React.ReactNode) =>
  render(
    <QueryTestWrapper>
      <ToastProvider>{node}</ToastProvider>
    </QueryTestWrapper>,
  );
const photos = () => [...document.querySelectorAll('img')].map((i) => i.getAttribute('src'));
const detail = () =>
  mount(<UserDetail user={ANA} access={undefined} accessFailed={false} onRetryAccess={() => {}} onChanged={() => {}} />);

describe('the photo is shown', () => {
  it('in the header menu, without changing the name of the button', () => {
    mount(<UserProfileDropdown username="Ana Pérez" photoUrl={PHOTO} canManageSetup={false} />);
    expect(photos()).toEqual([SRC]);
    expect(screen.getByRole('button', { name: 'Cuenta de Ana Pérez, Sin conjunto de permisos' })).toBeTruthy();
  });

  it('in the users list', () => {
    mount(<UsersList users={[ANA]} access={undefined} accessFailed={false} onRetryAccess={() => {}} onOpen={() => {}} />);
    expect(photos()).toContain(SRC);
  });

  it('in the picker of people to assign', () => {
    mount(<AssignPeopleModal itemLabel="Ventas" candidates={[ANA]} busy={false} onClose={() => {}} onAssign={() => {}} />);
    expect(photos()).toEqual([SRC]);
    expect(screen.getByRole('checkbox', { name: 'Ana Pérez' })).toBeTruthy();
  });
});

describe('my profile', () => {
  it.each([
    [undefined, 'Agregar foto'],
    [PHOTO, 'Cambiar foto'],
  ])('with photo %s offers «%s», which opens the window', (photoUrl, label) => {
    mount(<ProfilePhoto name="Ana Pérez" photoUrl={photoUrl} actingAsName={null} />);
    expect(photos()).toEqual(photoUrl ? [SRC] : []);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(screen.getByRole('dialog', { name: 'Cambiar foto' })).toBeTruthy();
  });

  it('says whose it is while acting as another person', () => {
    mount(<ProfilePhoto name="Bob" actingAsName="Bob" />);
    expect(screen.getByText('Estás viendo como Bob: esta es su foto, y si la cambiás queda en su cuenta.')).toBeTruthy();
  });
});

describe('the page of another person', () => {
  it('offers the window with both grants', async () => {
    detail();
    expect(photos()).toEqual([SRC]);
    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar foto de Ana Pérez' }));
    expect(screen.getByText(/^La foto de Ana Pérez\./)).toBeTruthy();
  });

  it.each([[['setup:manage']], [['tool.user-photos:execute']], [[]]])('hides it with %j', async (held) => {
    permissions = held;
    detail();
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/auth/me', expect.anything()));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /foto/ })).toBeNull();
  });
});
