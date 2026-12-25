// ---------------------------------------------------------------------------
// EntityScreen.tsx — composable screen surface.
//
// Owns the <Suspense> boundary around an async body so navigations to a
// record show EntityDetailSkeleton / ScreenSkeleton instead of blocking
// silently. Parallelizes listFields + getRecord; hydrates lookup options
// only when lookup fields exist.
// ---------------------------------------------------------------------------

import React, { Suspense } from 'react';
import type { JSX } from 'react';
import { notFound } from 'next/navigation';
import {
  getRecord,
  hydrateLookupFieldOptions,
  listFields,
  listRecords,
} from '@/core/lib/customObjectsClient';
import { loadRelatedListsForRecord } from '@/core/lib/registry/loadRelatedLists';
import { loadLineChoices } from '@/core/lib/registry/orderProductOptions';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import { resolveObjectLabelInfo } from '@/core/lib/registry/objectLabels';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import { recordDisplayLabel } from '@/core/lib/registry/recordDisplayLabel';
import { resolveTablePermissions } from '@/core/lib/permissions/resolveTablePermissions';
import { CustomObjectError, type FieldDefinition, type RecordEnvelope } from '@/core/types/customObjects';
import EntityList from './EntityList';
import EntityDetailView from './EntityDetailView';
import EntityExtension from './EntityExtension';
import { ORDER_KEY } from '@/core/lib/registry/entityExtensionKeys';
import EntitySuccessBanner from './EntitySuccessBanner';
import EntityDetailSkeleton from './EntityDetailSkeleton';
import EntityListSkeleton from './EntityListSkeleton';
import { PermissionProvider } from './PermissionProvider';
import PermissionBoundary from './PermissionBoundary';
import LoadError from './LoadError';
import { permissionFailure } from './permissionFailure';
import RecordDenied from './RecordDenied';
import DeletedRecord from './DeletedRecord';
import { pluralLabelEs, singularLabelEs } from '@/core/lib/registry/entityLabels';

export interface EntityScreenProps {
  objectKey: string;
  slug: string;
  recordId?: string;
  searchParams?: Promise<Record<string, string | undefined>>;
}

const EXTENSION_REGISTRY: Record<
  string,
  React.ComponentType<{
    objectKey: string;
    context?: 'form' | 'detail';
  }>
> = {
  [ORDER_KEY]: EntityExtension as React.ComponentType<{
    objectKey: string;
    context?: 'form' | 'detail';
  }>,
};

function isExtensionKey(key: string): boolean {
  return key in EXTENSION_REGISTRY;
}

/** The record is not among the live ones: it may be in the bin. */
class RecordGone extends Error {}

/** The bin has no lookup by id: its newest pages are read (500 deletions back). */
const BIN_PAGES = 5;
const BIN_PAGE_SIZE = 100;

async function findInBin(apiName: string, recordId: string): Promise<RecordEnvelope | null> {
  try {
    for (let page = 1; page <= BIN_PAGES; page += 1) {
      const { items } = await listRecords({
        apiName,
        page,
        pageSize: BIN_PAGE_SIZE,
        legacy: 'offset',
        deleted: true,
      });
      const found = items.find((item) => item.id === recordId);
      if (found) return found;
      if (items.length < BIN_PAGE_SIZE) return null;
    }
  } catch {
    // An unreadable bin says nothing: the answer stays «no encontrado».
  }
  return null;
}

function ScreenSkeleton({ detail }: { detail?: boolean }) {
  if (detail) return <EntityDetailSkeleton />;
  return <EntityListSkeleton />;
}

async function EntityScreenBody({
  objectKey,
  slug,
  recordId,
  searchParams,
}: EntityScreenProps): Promise<JSX.Element> {
  const sp = (await (searchParams ?? Promise.resolve({}))) as {
    page?: string;
    fresh?: string;
  };
  const page = parseInt(sp.page ?? '1', 10) || 1;
  const shouldRenderForm = Boolean(recordId);
  const fresh = sp.fresh === '1';

  let fields: FieldDefinition[] = [];
  let record: RecordEnvelope | null = null;
  let relatedLists: RelatedListPayload[] = [];
  let objectLabels: ObjectLabelInfo = {};
  let lookupOptions: Record<string, Array<{ value: string; label: string }>> =
    {};

  const permissions = await resolveTablePermissions({ apiName: objectKey });

  // Without reading the object nothing is fetched (the API would refuse it). A failed read of the
  // grants also lands here: fail-closed, with the reason and a retry.
  if (!permissions.canRead) {
    const unread = await permissionFailure();
    return (
      <div data-testid="entity-screen">
        {unread ? <LoadError message={unread} /> : <RecordDenied />}
      </div>
    );
  }

  if (shouldRenderForm) {
    // Parallelize schema + record + related lists — related discovery walks
    // other object schemas but must not serialize behind the parent fetch.
    try {
      const fieldsLoad = listFields(objectKey);
      const recordLoad = recordId
        ? getRecord({ apiName: objectKey, recordId }).catch((err: unknown) => {
            if (err instanceof CustomObjectError && err.statusCode === 404) throw new RecordGone();
            throw err;
          })
        : Promise.resolve(null);
      // The names of its references wait only for what they need, not for the related lists.
      const optionsLoad = Promise.all([fieldsLoad, recordLoad]).then(([loaded, found]) =>
        hydrateLookupFieldOptions(loaded, found ? [found] : []),
      );
      const choicesLoad = loadLineChoices(objectKey, recordId);
      let lineChoices: Awaited<typeof choicesLoad>;
      [fields, record, relatedLists, objectLabels, lookupOptions, lineChoices] = await Promise.all([
        fieldsLoad,
        recordLoad,
        recordId
          ? loadRelatedListsForRecord(objectKey, recordId, permissions.grants)
          : Promise.resolve([] as RelatedListPayload[]),
        resolveObjectLabelInfo(objectKey),
        optionsLoad,
        choicesLoad,
      ]);
      if (lineChoices) lookupOptions = { ...lookupOptions, productId: lineChoices };
    } catch (err) {
      if (err instanceof RecordGone) {
        // Only who may restore learns that it existed.
        const deleted = permissions.canDelete ? await findInBin(objectKey, recordId!) : null;
        if (!deleted) notFound();
        const labels = await resolveObjectLabelInfo(objectKey);
        return (
          <div data-testid="entity-screen">
            <DeletedRecord
              objectKey={objectKey}
              slug={slug}
              recordId={recordId!}
              name={recordDisplayLabel(deleted)}
              singular={singularLabelEs(objectKey, labels).toLocaleLowerCase('es')}
              plural={pluralLabelEs(objectKey, labels)}
            />
          </div>
        );
      }
      // Refused by the server (a 404 is already «no encontrado»).
      if (err instanceof CustomObjectError && err.statusCode === 403) {
        return (
          <div data-testid="entity-screen">
            <RecordDenied />
          </div>
        );
      }
      throw err;
    }
  }

  const showSuccessBanner = fresh && record !== null;

  const recordSurface = shouldRenderForm ? (
    <PermissionBoundary
      capability="read"
      table={objectKey}
      permissions={permissions}
    >
      <EntityDetailView
        objectKey={objectKey}
        slug={slug}
        recordId={recordId!}
        record={record}
        fields={fields}
        lookupOptions={lookupOptions}
        relatedLists={relatedLists}
        objectLabels={objectLabels}
      />
    </PermissionBoundary>
  ) : (
    <EntityList
      objectKey={objectKey}
      slug={slug}
      page={page}
      searchParams={searchParams as
        | Promise<Record<string, string | string[] | undefined>>
        | undefined}
      canRead={permissions.canRead}
      canDelete={permissions.canDelete}
      grants={permissions.grants}
    />
  );

  const ExtensionComponent =
    recordId && isExtensionKey(objectKey)
      ? EXTENSION_REGISTRY[objectKey]
      : null;

  return (
    <PermissionProvider value={permissions}>
      <div data-testid="entity-screen">
        {showSuccessBanner && record ? (
          <EntitySuccessBanner label={recordDisplayLabel(record)} />
        ) : null}
        {recordSurface}
        {ExtensionComponent ? (
          <ExtensionComponent
            objectKey={objectKey}
            context="detail"
          />
        ) : null}
      </div>
    </PermissionProvider>
  );
}

/**
 * Sync shell so Suspense can show a skeleton while EntityScreenBody
 * fetches. Tests that previously `await EntityScreen(...)` should call
 * `await EntityScreenBody(...)` instead.
 */
export default function EntityScreen(props: EntityScreenProps): JSX.Element {
  return (
    <Suspense fallback={<ScreenSkeleton detail={Boolean(props.recordId)} />}>
      <EntityScreenBody {...props} />
    </Suspense>
  );
}

export { EntityScreenBody };
