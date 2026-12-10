// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockVerifyToken = vi.fn();
const mockFetchEffectiveGrants = vi.fn();

vi.mock('@/core/auth/jwt', async () => {
  const actual = await vi.importActual<typeof import('@/core/auth/jwt')>(
    '@/core/auth/jwt',
  );
  return {
    ...actual,
    verifyToken: mockVerifyToken,
  };
});

vi.mock('@/custom/lib/permissions/fetchEffectiveGrants', () => ({
  fetchEffectiveGrants: mockFetchEffectiveGrants,
}));

const { resolveTablePermissions } = await vi.importActual<{
  resolveTablePermissions: (input: {
    apiName: string;
    cookies?: () => Promise<ReadonlyMap<string, { value: string }>>;
  }) => Promise<{
    apiName: string;
    canRead: boolean;
    canCreate: boolean;
    canEdit: boolean;
    canDelete: boolean;
    profile: 'admin' | 'agent' | 'user';
  }>;
}>('@/custom/lib/permissions/resolveTablePermissions');

function mockCookies(token: string | null) {
  const map = new Map<string, { value: string }>();
  if (token !== null) map.set('vantegrate_session', { value: token });
  return async () => map as ReadonlyMap<string, { value: string }>;
}

describe('resolveTablePermissions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns all-false when the session cookie is missing', async () => {
    const result = await resolveTablePermissions({
      apiName: 'Customer',
      cookies: mockCookies(null),
    });

    expect(result.canRead).toBe(false);
    expect(result.canCreate).toBe(false);
    expect(result.canEdit).toBe(false);
    expect(result.canDelete).toBe(false);
    expect(mockVerifyToken).not.toHaveBeenCalled();
  });

  it('returns all-false when the JWT is invalid', async () => {
    mockVerifyToken.mockReturnValue(null);

    const result = await resolveTablePermissions({
      apiName: 'Customer',
      cookies: mockCookies('invalid-token'),
    });

    expect(result.canRead).toBe(false);
    expect(mockVerifyToken).toHaveBeenCalledWith('invalid-token');
    expect(mockFetchEffectiveGrants).not.toHaveBeenCalled();
  });

  it('admin role grants full Customer CRUD from customers:* keys', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'admin',
      username: 'admin',
      displayName: 'Admin',
    });
    mockFetchEffectiveGrants.mockResolvedValue([
      'customers:read',
      'customers:create', 'customers:edit',
      'customers:delete',
      'products:read',
    ]);

    const result = await resolveTablePermissions({
      apiName: 'Customer',
      cookies: mockCookies('admin-jwt'),
    });

    expect(result.canRead).toBe(true);
    expect(result.canCreate).toBe(true);
    expect(result.canEdit).toBe(true);
    expect(result.canDelete).toBe(true);
    expect(result.profile).toBe('admin');
    expect(mockFetchEffectiveGrants).toHaveBeenCalledWith(
      'vantegrate_session=admin-jwt',
    );
  });

  it('does not invent CRUD for a custom object without its own keys', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'admin',
      username: 'admin',
      displayName: 'Admin',
    });
    mockFetchEffectiveGrants.mockResolvedValue([
      'customers:read',
      'customers:create', 'customers:edit',
      'custom_objects:create', 'custom_objects:edit',
    ]);

    const result = await resolveTablePermissions({
      apiName: 'Project__c',
      cookies: mockCookies('admin-jwt'),
    });

    expect(result.canRead).toBe(false);
    expect(result.canCreate).toBe(false);
    expect(result.canEdit).toBe(false);
    expect(result.canDelete).toBe(false);
  });

  it('operator write on products enables create+edit, not delete', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'user',
      username: 'op',
      displayName: 'Operator',
    });
    mockFetchEffectiveGrants.mockResolvedValue([
      'products:read',
      'products:create', 'products:edit',
    ]);

    const result = await resolveTablePermissions({
      apiName: 'Product',
      cookies: mockCookies('op-jwt'),
    });

    expect(result.canRead).toBe(true);
    expect(result.canCreate).toBe(true);
    expect(result.canEdit).toBe(true);
    expect(result.canDelete).toBe(false);
    expect(result.profile).toBe('user');
  });

  it('viewer read-only on orders', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'user',
      username: 'viewer',
      displayName: 'Viewer',
    });
    mockFetchEffectiveGrants.mockResolvedValue(['orders:read']);

    const result = await resolveTablePermissions({
      apiName: 'Order',
      cookies: mockCookies('viewer-jwt'),
    });

    expect(result.canRead).toBe(true);
    expect(result.canCreate).toBe(false);
    expect(result.canEdit).toBe(false);
    expect(result.canDelete).toBe(false);
  });

  it('deny-by-default when the object has no matching grant', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'user',
      username: 'user',
      displayName: 'User',
    });
    mockFetchEffectiveGrants.mockResolvedValue(['customers:read']);

    const result = await resolveTablePermissions({
      apiName: 'Product',
      cookies: mockCookies('user-jwt'),
    });

    expect(result.canRead).toBe(false);
    expect(result.canEdit).toBe(false);
  });

  it('never throws — /me failure returns all-false', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'admin',
      username: 'admin',
      displayName: 'Admin',
    });
    mockFetchEffectiveGrants.mockRejectedValue(new Error('upstream down'));

    const result = await resolveTablePermissions({
      apiName: 'Customer',
      cookies: mockCookies('admin-jwt'),
    });

    expect(result.canRead).toBe(false);
    expect(result.canEdit).toBe(false);
  });

  it('honors muting: missing write key after /me union means no edit', async () => {
    mockVerifyToken.mockReturnValue({
      role: 'admin',
      username: 'admin',
      displayName: 'Admin',
    });
    mockFetchEffectiveGrants.mockResolvedValue(['customers:read']);

    const result = await resolveTablePermissions({
      apiName: 'Customer',
      cookies: mockCookies('admin-jwt'),
    });

    expect(result.canRead).toBe(true);
    expect(result.canEdit).toBe(false);
    expect(result.canCreate).toBe(false);
    expect(result.canDelete).toBe(false);
  });
});
