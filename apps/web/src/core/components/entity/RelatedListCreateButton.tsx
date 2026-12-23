'use client';

// ---------------------------------------------------------------------------
// RelatedListCreateButton — Nuevo <child> from a related list, with the
// parent FK prefilled so agents don't re-pick the customer/account.
// ---------------------------------------------------------------------------

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LOOKUP_NAMELESS } from '@/core/lib/registry/lookupNames';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import EntityFormModal from './EntityFormModal';
import { usePermissions } from './PermissionProvider';
import { singularLabelEs } from '@/core/lib/registry/entityLabels';

export interface RelatedListCreateButtonProps {
  childObjectApiName: string;
  childSlug: string;
  childLabel: string;
  /** Schema singular — e.g. «Pedido». Required for Spanish CTAs. */
  childSingularLabel: string;
  fields: FieldDefinition[];
  foreignKeyFieldApiName: string;
  parentRecordId: string;
  parentLabel?: string;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /** Compact style for the related-list header. */
  compact?: boolean;
}

function stubCreateRecord(
  foreignKeyFieldApiName: string,
  parentRecordId: string,
): RecordEnvelope {
  return {
    id: '',
    objectId: '',
    data: { [foreignKeyFieldApiName]: parentRecordId },
    createdAt: '',
    updatedAt: '',
    deletedAt: null,
    createdBy: '',
    lastModifiedBy: '',
  };
}

export default function RelatedListCreateButton({
  childObjectApiName,
  childSlug,
  childLabel,
  childSingularLabel,
  fields,
  foreignKeyFieldApiName,
  parentRecordId,
  parentLabel,
  lookupOptions,
  compact = false,
}: RelatedListCreateButtonProps) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { canCreate } = usePermissions();

  const seedRecord = useMemo(
    () => stubCreateRecord(foreignKeyFieldApiName, parentRecordId),
    [foreignKeyFieldApiName, parentRecordId],
  );

  const mergedLookupOptions = useMemo(() => {
    const next = { ...(lookupOptions ?? {}) };
    const given = parentLabel?.trim();
    const label = given && given !== parentRecordId ? given : LOOKUP_NAMELESS;
    next[foreignKeyFieldApiName] = [
      { value: parentRecordId, label },
      ...(next[foreignKeyFieldApiName] ?? []).filter(
        (o) => o.value !== parentRecordId,
      ),
    ];
    return next;
  }, [lookupOptions, foreignKeyFieldApiName, parentRecordId, parentLabel]);

  const objectLabels = useMemo(
    () => ({
      label: childSingularLabel,
      pluralLabel: childLabel,
    }),
    [childSingularLabel, childLabel],
  );

  const singular = singularLabelEs(childObjectApiName, objectLabels);
  // Title case for the button («Nuevo Pedido»), sentence case for aria.
  const singularTitle =
    singular.charAt(0).toUpperCase() + singular.slice(1);
  const triggerLabel = `Nuevo ${singularTitle}`;

  const onSuccess = useCallback(() => {
    router.refresh();
  }, [router]);

  if (!canCreate) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="related-list-create"
        className={
          compact
            ? 'shrink-0 inline-flex items-center min-h-11 sm:min-h-9 px-2.5 rounded-md text-xs font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
            : 'inline-flex items-center min-h-9 px-3 rounded-md text-sm font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
        }
        aria-label={`${triggerLabel} vinculado a este registro`}
      >
        {triggerLabel}
      </button>
      <EntityFormModal
        description="Asociá un nuevo registro a este padre."
        open={open}
        onClose={() => setOpen(false)}
        mode="create"
        objectKey={childObjectApiName}
        slug={childSlug}
        fields={fields}
        record={seedRecord}
        lookupOptions={mergedLookupOptions}
        objectLabels={objectLabels}
        onSuccess={onSuccess}
      />
    </>
  );
}
