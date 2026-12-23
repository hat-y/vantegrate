'use client';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import EntityDetailLayout from './EntityDetailLayout';
import EntityFormModal from './EntityFormModal';
import { usePermissions } from './PermissionProvider';
import { RecordChangeContext } from './RecordChange';
import { withOrderLines } from '@/core/lib/registry/orderLineList';

export interface EntityDetailViewProps {
  objectKey: string;
  slug: string;
  recordId: string;
  record: RecordEnvelope | null;
  fields: FieldDefinition[];
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  relatedLists?: RelatedListPayload[];
  objectLabels?: ObjectLabelInfo;
  onSaved?: (recordId: string) => void;
}

export default function EntityDetailView({
  objectKey,
  slug,
  recordId,
  record,
  fields,
  lookupOptions,
  relatedLists = [],
  objectLabels,
  onSaved,
}: EntityDetailViewProps) {
  const [isEditOpen, setIsEditOpen] = useState(false);
  // Optimistic field edits and server answers, tagged with the `record` they apply to: a new
  // record (after router.refresh) discards them without an effect.
  const [override, setOverride] = useState<{
    source: typeof record;
    data: Record<string, unknown>;
    updatedAt?: string;
  } | null>(null);
  const current = override && override.source === record ? override : null;
  const recordData = current?.data ?? record?.data ?? {};
  const router = useRouter();
  const { canEdit } = usePermissions();
  const [, startTransition] = useTransition();

  const openEdit = useCallback(() => setIsEditOpen(true), []);
  const closeEdit = useCallback(() => setIsEditOpen(false), []);
  const handleSuccess = useCallback(
    (savedId: string) => {
      onSaved?.(savedId);
      router.refresh();
    },
    [onSaved, router],
  );

  const onFieldSaved = useCallback(
    (apiName: string, nextValue: unknown) => {
      setOverride((prev) => ({
        source: record,
        data: {
          ...(prev && prev.source === record ? prev.data : (record?.data ?? {})),
          [apiName]: nextValue,
        },
      }));
      startTransition(() => {
        router.refresh();
      });
    },
    [router, record],
  );

  const queue = useRef<Promise<void>>(Promise.resolve());
  const [writes, setWrites] = useState(0);
  const enqueue = useCallback((task: () => Promise<void>) => {
    setWrites((n) => n + 1);
    queue.current = queue.current.then(task).finally(() => setWrites((n) => n - 1));
  }, []);
  // An answer may arrive after the page was loaded again: it applies to the record shown then.
  const shown = useRef(record);
  useLayoutEffect(() => {
    shown.current = record;
  }, [record]);
  const apply = useCallback(
    (next: RecordEnvelope) =>
      setOverride({ source: shown.current, data: next.data, updatedAt: next.updatedAt }),
    [],
  );
  const change = useMemo(() => ({ apply, enqueue, saving: writes > 0 }), [apply, enqueue, writes]);

  const displayRecord =
    record == null
      ? null
      : ({
          ...record,
          data: recordData,
          updatedAt: current?.updatedAt ?? record.updatedAt,
        } as RecordEnvelope);

  return (
    <RecordChangeContext.Provider value={change}>
      <EntityDetailLayout
        objectKey={objectKey}
        slug={slug}
        recordId={recordId}
        fields={fields}
        record={displayRecord}
        recordData={recordData}
        onFieldSaved={onFieldSaved}
        canEdit={canEdit}
        onEditClick={canEdit ? openEdit : undefined}
        lookupOptions={lookupOptions}
        relatedLists={withOrderLines(relatedLists, recordData)}
        objectLabels={objectLabels}
      />
      <EntityFormModal
        description="Editá los campos del registro y guardá los cambios."
        open={isEditOpen}
        onClose={closeEdit}
        mode="edit"
        objectKey={objectKey}
        slug={slug}
        recordId={recordId}
        fields={fields}
        record={displayRecord}
        lookupOptions={lookupOptions}
        onSuccess={handleSuccess}
      />
    </RecordChangeContext.Provider>
  );
}
