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
import type { FieldDefinition, RecordEnvelope } from '@/custom/types/customObjects';
import EntityActionsMenu from './EntityActionsMenu';
import EntityFormModal from './EntityFormModal';

export interface EntityListRowActionsProps {
  objectKey: string;
  slug: string;
  fields: FieldDefinition[];
  record: RecordEnvelope;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
}

export default function EntityListRowActions({
  objectKey,
  slug,
  fields,
  record,
  lookupOptions,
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
      />
      <EntityFormModal
        description="Editá los campos del registro y guardá los cambios."
        open={editOpen}
        onClose={closeEdit}
        mode="edit"
        objectKey={objectKey}
        slug={slug}
        recordId={record.id}
        fields={fields}
        record={record}
        lookupOptions={lookupOptions}
        onSuccess={handleSuccess}
      />
    </>
  );
}
