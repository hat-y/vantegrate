// @vitest-environment jsdom
// S6: the delete dialog takes the people count from the list response (no assignments request).
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { admins, stubApi, type Calls } from '../permission-sets/__tests__/harness';

const nav = vi.hoisted(() => ({
  router: { push: () => {}, replace: () => {} },
  params: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => nav.params,
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetsPage } from '../PermissionSetsPage';

let calls: Calls;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('delete dialog with counts from the list', () => {
  it('says how many people lose the set from peopleTotal and asks for no assignments', async () => {
    calls = stubApi({ groups: [] });
    render(
      <ToastProvider>
        <PermissionSetsPage initialSets={[{ ...admins, peopleTotal: 3 }]} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Administradores»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar' }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(/3 personas pierden/);
    expect(calls.filter((c) => c.url.includes('/assignments'))).toEqual([]);
  });
});
