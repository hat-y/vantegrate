// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityScreenBody.test.tsx — unit tests for EntityScreenBody (REQ-GEN-007).
//
// Slide 5 of feat/entity-form-prod-readiness: the create and edit flows
// no longer branch on searchParams.mode. The screen now branches on
// recordId only:
//   - recordId defined  -> EntityDetailView (client wrapper that owns
//                          the edit modal)
//   - recordId undefined -> EntityList (server component, with the
//                          CreateEntityButton modal-trigger embedded)
//
// The tests in this file cover:
//   (a) recordId undefined -> EntityList renders.
//   (b) recordId defined   -> EntityDetailView renders.
//   (c) Suspense boundary wraps the tree.
//   (d) searchParams.mode is IGNORED — no console.warn, no branching.
//       The create/edit flows live entirely inside client-side modals.
//   (e) ?fresh=1 success banner still renders when a record is loaded.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import type { RecordEnvelope } from '@/custom/types/customObjects';

// Mock the child components and the client.
vi.mock('@/custom/lib/customObjectsClient', () => ({
  listFields: vi.fn().mockResolvedValue([]),
  listRecords: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 }),
  getRecord: vi.fn().mockResolvedValue(null),
  getLookupOptions: vi.fn().mockResolvedValue([]),
  hydrateLookupFieldOptions: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/custom/lib/permissions/resolveTablePermissions', () => ({
  resolveTablePermissions: vi.fn().mockResolvedValue({
    apiName: 'Customer',
    canRead: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    profile: 'admin',
    grants: [],
  }),
}));

vi.mock('../EntityList', () => ({
  default: function MockEntityList(props: Record<string, unknown>) {
    return (
      <div
        data-testid="mock-entity-list"
        data-slug={props.slug as string}
        data-key={props.objectKey as string}
        data-can-read={String(props.canRead)}
      />
    );
  },
}));

// EntityDetailView is the new client wrapper that owns the edit modal
// (slide 5). We render it as a stub that surfaces the props the screen
// passes — no need to mount the real modal in this test.
vi.mock('../EntityDetailView', () => ({
  default: function MockEntityDetailView(props: Record<string, unknown>) {
    return (
      <div
        data-testid="mock-entity-detail-view"
        data-key={props.objectKey as string}
        data-rid={props.recordId as string}
        data-slug={props.slug as string}
      />
    );
  },
}));

// Mock EntitySuccessBanner so the slice 4 tests can assert its label
// without rendering the real component (which uses useRouter + useEffect).
vi.mock('../EntitySuccessBanner', () => ({
  default: function MockEntitySuccessBanner(props: { label: string }) {
    return <div data-testid="mock-success-banner" data-label={props.label} />;
  },
}));

// We need to import after mocks are set up so that the module graph
// resolves the mocked children.
const { EntityScreenBody } = await import('../EntityScreen');
const { getRecord } = await import('@/custom/lib/customObjectsClient');
const { resolveTablePermissions } = await import(
  '@/custom/lib/permissions/resolveTablePermissions'
);

function makeRecord(data: Record<string, unknown>, id = 'rec-1'): RecordEnvelope {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EntityScreenBody', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    document.body.innerHTML = '';
  });

  // (a) recordId undefined → EntityList renders.

  it('renders EntityList when recordId is undefined', async () => {
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-list')).toBeDefined();
    expect(screen.queryByTestId('mock-entity-detail-view')).toBeNull();
  });

  // (b) recordId defined → EntityDetailView renders.

  it('renders EntityDetailView when recordId is defined', async () => {
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      recordId: 'rec-456',
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-detail-view')).toBeDefined();
    const view = screen.getByTestId('mock-entity-detail-view');
    expect(view.getAttribute('data-slug')).toBe('customers');
    expect(screen.queryByTestId('mock-entity-list')).toBeNull();
  });

  // (c) Suspense boundary present in the rendered tree.

  it('wraps content in the entity-screen root', async () => {
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
    });

    render(jsx as React.ReactElement);
    expect(screen.getByTestId('entity-screen')).toBeDefined();
  });

  // (d) Slide 5: searchParams.mode is no longer used. The create and
  //     edit flows live inside client-side modals; the URL does not
  //     change. We assert that the screen does NOT branch on it and
  //     does NOT log a warning for unknown modes.

  it('does not branch on searchParams.mode — passes every mode through unchanged', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 'delete' is an unknown mode. The old code would have logged a
    // warning and defaulted to 'view'. The new screen ignores mode
    // entirely — recordId undefined -> list page regardless of mode.
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ mode: 'delete' }),
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-list')).toBeDefined();
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('EntityScreen: unknown mode'),
    );

    warnSpy.mockRestore();
  });

  it('does not branch on mode=edit when recordId is undefined', async () => {
    // The legacy flow rendered EntityForm in edit/create mode via
    // ?mode=create. After slide 5, that path is removed — the list
    // renders regardless of the mode query param.
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ mode: 'create' }),
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-list')).toBeDefined();
    expect(screen.queryByTestId('mock-entity-detail-view')).toBeNull();
  });

  it('renders EntityDetailView when recordId is defined regardless of mode', async () => {
    // The legacy flow rendered EntityForm in edit/create mode via
    // ?mode=edit. After slide 5, that path is removed — the detail
    // view always renders for a recordId.
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      recordId: 'rec-42',
      searchParams: Promise.resolve({ mode: 'edit' }),
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-detail-view')).toBeDefined();
    const view = screen.getByTestId('mock-entity-detail-view');
    expect(view.getAttribute('data-rid')).toBe('rec-42');
  });

  // (e) Slice 4: ?fresh=1 success banner.

  it('renders the success banner when ?fresh=1 and a record is loaded', async () => {
    vi.mocked(getRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'Alice' }, 'rec-42'),
    );

    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      recordId: 'rec-42',
      searchParams: Promise.resolve({ fresh: '1' }),
    });
    render(jsx as React.ReactElement);

    const banner = screen.getByTestId('mock-success-banner');
    expect(banner).toBeDefined();
    expect(banner.getAttribute('data-label')).toBe('Alice');

    // The banner appears BEFORE the detail view in the rendered tree.
    const screenDiv = screen.getByTestId('entity-screen');
    const children = Array.from(screenDiv.children);
    const bannerIdx = children.findIndex(
      (el) => el.getAttribute('data-testid') === 'mock-success-banner',
    );
    const viewIdx = children.findIndex(
      (el) => el.getAttribute('data-testid') === 'mock-entity-detail-view',
    );
    expect(bannerIdx).toBeGreaterThanOrEqual(0);
    expect(viewIdx).toBeGreaterThanOrEqual(0);
    expect(bannerIdx).toBeLessThan(viewIdx);
  });

  it('does NOT render the success banner when ?fresh=1 is absent', async () => {
    vi.mocked(getRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'Alice' }, 'rec-1'),
    );

    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      recordId: 'rec-1',
      searchParams: Promise.resolve({}),
    });
    render(jsx as React.ReactElement);

    expect(screen.queryByTestId('mock-success-banner')).toBeNull();
  });

  it('does NOT render the success banner on the list page even with ?fresh=1', async () => {
    // recordId undefined -> list page. getRecord is not called, so no
    // record is available, so the banner must not render even if
    // ?fresh=1 is present.
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ fresh: '1' }),
    });
    render(jsx as React.ReactElement);

    expect(screen.getByTestId('mock-entity-list')).toBeDefined();
    expect(screen.queryByTestId('mock-success-banner')).toBeNull();
  });

  it('falls back to the record id when the banner label has no label-key match', async () => {
    vi.mocked(getRecord).mockResolvedValueOnce(
      makeRecord({ unrelatedField: 'value' }, 'rec-fallback'),
    );

    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
      recordId: 'rec-fallback',
      searchParams: Promise.resolve({ fresh: '1' }),
    });
    render(jsx as React.ReactElement);

    const banner = screen.getByTestId('mock-success-banner');
    expect(banner.getAttribute('data-label')).toBe('rec-fallback');
  });

  it('resolves permissions once and mounts PermissionProvider', async () => {
    const jsx = await EntityScreenBody({
      objectKey: 'Customer',
      slug: 'customers',
    });
    render(jsx as React.ReactElement);

    expect(vi.mocked(resolveTablePermissions)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resolveTablePermissions)).toHaveBeenCalledWith({
      apiName: 'Customer',
    });
    expect(screen.getByTestId('entity-screen')).toBeTruthy();
    expect(
      screen.getByTestId('mock-entity-list').getAttribute('data-can-read'),
    ).toBe('true');
  });
});