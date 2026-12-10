// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockResolveTablePermissions = vi.fn();

vi.mock('@/custom/lib/permissions/resolveTablePermissions', () => ({
  resolveTablePermissions: mockResolveTablePermissions,
}));

const { requireCapability } = await vi.importActual<{
  requireCapability: (input: {
    apiName: string;
    capability: 'read' | 'create' | 'edit' | 'delete';
    fieldApiName?: string;
  }) => Promise<{ profile: 'admin' | 'agent' | 'user'; grants: readonly string[] }>;
}>('@/custom/lib/permissions/requireCapability');

describe('requireCapability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns { profile } when the requested capability is present', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Customer',
      canRead: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      profile: 'admin',
    });

    const result = await requireCapability({
      apiName: 'Customer',
      capability: 'read',
    });

    expect(result.profile).toBe('admin');
  });

  it('throws CustomObjectError(404, OBJECT_NOT_FOUND) when read capability is missing', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Order',
      canRead: false,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    });

    await expect(
      requireCapability({ apiName: 'Order', capability: 'read' }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'OBJECT_NOT_FOUND',
    });
  });

  it('throws CustomObjectError(403, FORBIDDEN) when create capability is missing', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Customer',
      canRead: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      profile: 'admin',
    });

    await expect(
      requireCapability({ apiName: 'Customer', capability: 'create' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });

  it('throws CustomObjectError(403, FORBIDDEN) when edit capability is missing', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Customer',
      canRead: true,
      canCreate: true,
      canEdit: false,
      canDelete: false,
    });

    await expect(
      requireCapability({ apiName: 'Customer', capability: 'edit' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });

  it('throws FIELD_PERMISSION when object edit is granted but FLS blocks the field', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Customer',
      canRead: true,
      canCreate: true,
      canEdit: true,
      canDelete: false,
      profile: 'user',
      grants: [
        'customers:read',
        'customers:create', 'customers:edit',
        'customers.Name:read',
        'customers.email:read',
        'customers.email:edit',
      ],
    });

    await expect(
      requireCapability({
        apiName: 'Customer',
        capability: 'edit',
        fieldApiName: 'Name',
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FIELD_PERMISSION',
    });

    await expect(
      requireCapability({
        apiName: 'Customer',
        capability: 'edit',
        fieldApiName: 'email',
      }),
    ).resolves.toMatchObject({ profile: 'user' });
  });

  it('throws CustomObjectError(403, FORBIDDEN) when delete capability is missing', async () => {
    mockResolveTablePermissions.mockResolvedValue({
      apiName: 'Customer',
      canRead: true,
      canCreate: true,
      canEdit: true,
      canDelete: false,
    });

    await expect(
      requireCapability({ apiName: 'Customer', capability: 'delete' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });
});
