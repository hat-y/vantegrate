// arch-guard-exempt-file: pre-existing JSX props `apiName={...}` forward the apiName to RestoreEntityButton; PR5a does not own this debt.
'use client';
import { useCallback, useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { FieldDefinition, RecordEnvelope } from '@/custom/types/customObjects';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import EntityDetailLayout from './EntityDetailLayout';
import EntityFormModal from './EntityFormModal';
import RestoreEntityButton from './RestoreEntityButton';
import { usePermissions } from './PermissionProvider';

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

function RestoreEntityWrapper({
  apiName,
  recordId,
}: {
  apiName: string;
  recordId: string;
}) {
  const { canDelete } = usePermissions();
  if (!canDelete) return null;

  return (
    <div
      data-testid="restore-entity-button"
      data-api-name={apiName}
      data-record-id={recordId}
      className="mt-3"
    >
      <RestoreEntityButton apiName={apiName} recordId={recordId} />
    </div>
  );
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
  const [recordData, setRecordData] = useState<Record<string, unknown>>(
    record?.data ?? {},
  );
  const router = useRouter();
  const { canEdit } = usePermissions();
  const [, startTransition] = useTransition();

  useEffect(() => {
    setRecordData(record?.data ?? {});
  }, [record]);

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
      setRecordData((prev) => ({ ...prev, [apiName]: nextValue }));
      startTransition(() => {
        router.refresh();
      });
    },
    [router],
  );

  const displayRecord =
    record == null
      ? null
      : ({ ...record, data: recordData } as RecordEnvelope);

  const isRecordDeleted = record != null && record.deletedAt != null;
  return (
    <>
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
        relatedLists={relatedLists}
        objectLabels={objectLabels}
      />
      {isRecordDeleted ? (
        <RestoreEntityWrapper apiName={objectKey} recordId={recordId} />
      ) : null}
      <EntityFormModal
        description="Editá los campos del registro y guardá los cambios."
        open={isEditOpen}
        onClose={closeEdit}
        mode="edit"
        objectKey={objectKey}
        slug={slug}
        recordId={recordId}
        fields={fields}
        record={record}
        lookupOptions={lookupOptions}
        onSuccess={handleSuccess}
      />
    </>
  );
}
