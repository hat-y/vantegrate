// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useEffectivePermissions } from '../useEffectivePermissions';

afterEach(() => vi.unstubAllGlobals());

describe('useEffectivePermissions', () => {
  it('exposes the permissions of /api/auth/me', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ user: { role_key: 'admin', permissions: ['setup:manage'] } }),
      }),
    );
    const { result } = renderHook(() => useEffectivePermissions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.permissions.has('setup:manage')).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('a /me failure grants nothing and reports the error (consumers hide gated UI)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
    const { result } = renderHook(() => useEffectivePermissions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.permissions.size).toBe(0);
    expect(result.current.roleKey).toBeNull();
    expect(result.current.error).toBe('No se pudieron cargar tus permisos.');
  });
});
