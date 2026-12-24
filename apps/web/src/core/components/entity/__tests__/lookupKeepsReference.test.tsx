// @vitest-environment jsdom
// Saving a record whose reference the person cannot see keeps it. Only HTTP is faked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { EntityFormInner } from '@/core/components/entity/EntityForm';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

const backend = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({ backendFetch: (...a: unknown[]) => backend(...a) }));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: () => ({ username: 'ana', role: 'user' }) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  redirect: vi.fn(),
}));

const ID = '0198a000-0000-7000-8000-000000000001';
const GRANTS = ['contact:read', 'contact:edit', 'contact.customerId:edit', 'contact.Name:edit'];
const field = (apiName: string, kind: 'text' | 'lookup', order: number): FieldDefinition => ({
  id: apiName,
  objectId: 'o',
  apiName,
  label: apiName,
  kind,
  required: false,
  isUnique: false,
  defaultValue: null,
  config: kind === 'lookup' ? { objectApiName: 'Customer' } : {},
  isIndexed: false,
  isActive: true,
  displayOrder: order,
  version: 1,
  createdAt: '',
  updatedAt: '',
});
const record = { id: 'c1', objectId: 'o', data: { Name: 'Beto', customerId: ID } } as unknown as RecordEnvelope;
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  backend.mockReset().mockImplementation(async (_req: unknown, path: string) => {
    if (path === '/api/v1/auth/me') return reply({ user: { permissions: GRANTS } });
    return reply({ ...record });
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('formulario con una referencia que no se puede ver', () => {
  it('guardar otro campo la deja como estaba', async () => {
    const options = { customerId: [{ value: ID, label: 'No tenés permiso para verlo', unresolved: true }] };
    renderWithQuery(
      <ToastProvider>
        <PermissionProvider
          value={{ apiName: 'Contact', canRead: true, canCreate: false, canEdit: true, canDelete: false, profile: 'user', grants: GRANTS }}
        >
          <EntityFormInner
            objectKey="Contact"
            slug="contacts"
            recordId="c1"
            mode="edit"
            fields={[field('Name', 'text', 1), field('customerId', 'lookup', 2)]}
            record={record}
            lookupOptions={options}
          />
        </PermissionProvider>
      </ToastProvider>,
    );
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('No tenés permiso para verlo');
    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.blur(screen.getByRole('combobox'));
    fireEvent.change(document.querySelector('#field-Name')!, { target: { value: 'Beto B' } });
    fireEvent.click(screen.getByTestId('entity-form-submit'));
    await waitFor(() => expect(backend.mock.calls.some((c) => c[2]?.method === 'PATCH')).toBe(true));
    const patch = backend.mock.calls.find((c) => c[2]?.method === 'PATCH')!;
    // Not sent, so the record keeps it: only what changed travels.
    expect(JSON.parse(patch[2].body as string).data).toEqual({ Name: 'Beto B' });
  });
});
