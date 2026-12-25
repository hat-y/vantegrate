// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to DeleteEntityButton; PR5a does not own this debt.
'use client';

// ---------------------------------------------------------------------------
// EntityListRowActions — list-row owner of the edit modal + actions menu.
//
// Shape brief: Editar from the list opens EntityFormModal without navigating
// to detail. Delete stays inside EntityActionsMenu / DeleteEntityButton.
// ---------------------------------------------------------------------------

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import EntityActionsMenu from './EntityActionsMenu';
import EntityFormModal from './EntityFormModal';
import { singularLabelEs, type ObjectLabelInfo } from '@/core/lib/registry/entityLabels';

export interface EntityListRowActionsProps {
  objectKey: string;
  slug: string;
  fields: FieldDefinition[];
  record: RecordEnvelope;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  objectLabels?: ObjectLabelInfo;
}

export default function EntityListRowActions({
  objectKey,
  slug,
  fields,
  record,
  lookupOptions,
  objectLabels,
}: EntityListRowActionsProps) {
  const [editOpen, setEditOpen] = useState(false);
  const router = useRouter();

  const openEdit = useCallback(() => setEditOpen(true), []);
  const closeEdit = useCallback(() => setEditOpen(false), []);

  const handleSuccess = useCallback(() => {
    router.refresh();
  }, [router]);

  return (
    <>
      <EntityActionsMenu
        apiName={objectKey}
        recordId={record.id}
        onEdit={openEdit}
        noun={singularLabelEs(objectKey, objectLabels)}
      />
      <EntityFormModal
        description="Cambiá lo que haga falta y guardá."
        open={editOpen}
        onClose={closeEdit}
        mode="edit"
        objectKey={objectKey}
        slug={slug}
        recordId={record.id}
        fields={fields}
        record={record}
        lookupOptions={lookupOptions}
        objectLabels={objectLabels}
        onSuccess={handleSuccess}
      />
    </>
  );
}
