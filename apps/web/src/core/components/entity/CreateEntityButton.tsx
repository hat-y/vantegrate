'use client';

// ---------------------------------------------------------------------------
// CreateEntityButton.tsx — client-side wrapper that owns the + Nuevo modal.
//
// Slide 5 of feat/entity-form-prod-readiness: the list page's "+ Nuevo"
// entry point is no longer a <Link> to ?mode=create. It is a client-side
// button that opens an EntityFormModal in 'create' mode over the current
// list. The server-side EntityList passes the pre-fetched fields to this
// component so the modal can render the form without a second round-trip.
//
// Architectural note: this module is purely a presentation wrapper. It
// owns modal state but delegates the form to EntityFormModal. The
// `successCount` prop is incremented by the parent when onSuccess fires
// so a router.refresh() can re-render the list with the new record.
// ---------------------------------------------------------------------------

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import EntityFormModal from './EntityFormModal';
import { usePermissions } from './PermissionProvider';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import { singularLabelEs } from '@/core/lib/registry/entityLabels';
import { useToast } from '@/core/components/ui/Toast';
import { createdOne } from '@/core/lib/registry/newWords';
import ActionMenu from '@/core/modules/sellium/excel/ActionMenu';
import { useBreakpoint } from '@/core/hooks/useBreakpoint';

const TRIGGER =
  'inline-flex h-11 items-center sm:h-9 px-4 bg-primary text-white rounded-md text-sm font-semibold hover:bg-primary/90 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CreateEntityButtonProps {
  /** Stable per-object identifier (stored apiName). */
  objectKey: string;
  /** URL slug used by the modal title and form payload. */
  slug: string;
  /** Schema for the create form, pre-fetched by EntityList. */
  fields: FieldDefinition[];
  /** Label for the trigger button. Defaults to '+ Nuevo'. */
  triggerLabel?: string;
  /**
   * Optional lookup option lists, keyed by field.apiName. Threaded
   * through to the modal so lookup fields can render their combobox.
   */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /** Schema labels for modal titles («Crear pedido»). */
  objectLabels?: ObjectLabelInfo;
  /**
   * Fired after a successful create. The parent can use this to refresh
   * the list data (e.g. via router.refresh) so the new record appears.
   * Called BEFORE the modal closes (which is the modal's own concern).
   */
  onCreated?: (recordId: string) => void;
  /**
   * Other ways of creating: with it the button opens a menu instead of the form. It gets how to
   * open the form and answers the menu's items. A phone keeps the plain button.
   */
  menu?: (openForm: () => void) => (close: () => void) => React.ReactNode;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function CreateEntityButton({
  objectKey,
  slug,
  fields,
  triggerLabel = '+ Nuevo',
  lookupOptions,
  objectLabels,
  onCreated,
  menu,
}: CreateEntityButtonProps) {
  const phone = useBreakpoint() === 'phone';
  const [isOpen, setIsOpen] = useState(false);
  const router = useRouter();
  const { canCreate } = usePermissions();
  const { toast } = useToast();

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);

  const handleSuccess = useCallback(
    (recordId: string) => {
      onCreated?.(recordId);
      router.refresh();
      const singular = singularLabelEs(objectKey, objectLabels);
      toast({ type: 'success', title: createdOne(singular) });
    },
    [onCreated, router, toast, objectKey, objectLabels],
  );

  if (!canCreate) return null;

  return (
    <>
      {menu && !phone ? (
        <ActionMenu
          label={
            <>
              {triggerLabel}
              <ChevronDown className="ml-1.5 size-4" aria-hidden="true" />
            </>
          }
          buttonClassName={TRIGGER}
          buttonProps={{ 'data-testid': 'create-entity-button' }}
        >
          {menu(open)}
        </ActionMenu>
      ) : (
        <button type="button" onClick={open} className={TRIGGER} data-testid="create-entity-button">
          {triggerLabel}
        </button>
      )}
      <EntityFormModal
        description="Completá los datos y guardá."
        open={isOpen}
        onClose={close}
        mode="create"
        objectKey={objectKey}
        slug={slug}
        fields={fields}
        record={null}
        lookupOptions={lookupOptions}
        objectLabels={objectLabels}
        onSuccess={handleSuccess}
      />
    </>
  );
}