// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRequireCapability = vi.fn();
const mockPatchRecord = vi.fn();

vi.mock('@/custom/lib/permissions/requireCapability', () => ({
  requireCapability: mockRequireCapability,
}));

vi.mock('@/custom/lib/customObjectsClient', () => ({
  patchRecord: mockPatchRecord,
}));

const { inlinePatchRecordAction } = await import('../InlineEdit.actions');
const { CustomObjectError } = await import('@/custom/types/customObjects');

describe('inlinePatchRecordAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireCapability.mockResolvedValue({ profile: 'admin' });
    mockPatchRecord.mockResolvedValue({ id: 'rec-1', data: {} });
  });

  it('patches a single field and returns ok', async () => {
    const result = await inlinePatchRecordAction({
      apiName: 'Customer',
      recordId: 'rec-1',
      fieldApiName: 'Name',
      value: 'Acme',
      fieldKind: 'text',
    });

    expect(result).toEqual({ kind: 'ok', nextValue: 'Acme' });
    expect(mockRequireCapability).toHaveBeenCalledWith({
      apiName: 'Customer',
      capability: 'edit',
      fieldApiName: 'Name',
    });
    expect(mockPatchRecord).toHaveBeenCalledWith({
      apiName: 'Customer',
      recordId: 'rec-1',
      data: { Name: 'Acme' },
    });
  });

  it('coerces number strings before patch', async () => {
    await inlinePatchRecordAction({
      apiName: 'Product',
      recordId: 'rec-1',
      fieldApiName: 'price',
      value: '12.5',
      fieldKind: 'number',
    });

    expect(mockPatchRecord).toHaveBeenCalledWith({
      apiName: 'Product',
      recordId: 'rec-1',
      data: { price: 12.5 },
    });
  });

  it('returns FORBIDDEN when requireCapability throws', async () => {
    mockRequireCapability.mockRejectedValue(
      new CustomObjectError(403, 'FORBIDDEN', 'no'),
    );

    const result = await inlinePatchRecordAction({
      apiName: 'Customer',
      recordId: 'rec-1',
      fieldApiName: 'Name',
      value: 'X',
    });

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.code).toBe('FORBIDDEN');
      expect(result.message).toMatch(/permisos/i);
    }
    expect(mockPatchRecord).not.toHaveBeenCalled();
  });

  it('returns humanized error when patchRecord fails', async () => {
    mockPatchRecord.mockRejectedValue(
      new CustomObjectError(400, 'VALIDATION_ERROR', 'bad'),
    );

    const result = await inlinePatchRecordAction({
      apiName: 'Customer',
      recordId: 'rec-1',
      fieldApiName: 'Name',
      value: '',
    });

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.code).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects missing identifiers', async () => {
    const result = await inlinePatchRecordAction({
      apiName: '',
      recordId: 'rec-1',
      fieldApiName: 'Name',
      value: 'x',
    });
    expect(result.kind).toBe('error');
    expect(mockPatchRecord).not.toHaveBeenCalled();
  });
});
