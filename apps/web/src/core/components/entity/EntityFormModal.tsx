'use client';

// ---------------------------------------------------------------------------
// EntityFormModal.tsx — modal wrapper around EntityForm.
//
// Bolder pass on the footer: action pair reads as a confident CTA peak using
// the system's own vocabulary (shadow-modal, navy, lucide Plus). One
// authored motion: hover scale-up + active scale-down on submit.
// Everything outside the footer is untouched.
// ---------------------------------------------------------------------------

import { useCallback, useId, useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import EntityForm from './EntityForm';
import Modal from '@/core/components/ui/Modal';
import EntityExtension from './EntityExtension';
import { useOptionalPermissions } from './PermissionProvider';
import { recordActionClass } from './RecordHeader';
import { recordPageExtension } from '@/core/lib/registry/entityExtensionKeys';
import { takesPictures } from '@/core/modules/pictures/mayChangePictures';
import {
  singularLabelEs,
  type ObjectLabelInfo,
} from '@/core/lib/registry/entityLabels';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useSavedNotice } from '@/core/lib/registry/useSavedNotice';

export interface EntityFormModalProps {
  open: boolean;
  onClose: () => void;
  mode: 'create' | 'edit';
  objectKey: string;
  slug: string;
  recordId?: string;
  fields: FieldDefinition[];
  record: RecordEnvelope | null;
  onSuccess?: (recordId: string) => void;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /** Schema labels so titles stay Spanish («Crear pedido»), not apiName. */
  objectLabels?: ObjectLabelInfo;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Optional description forwarded to the underlying Modal (FE-002). */
  description?: string;
  /**
    * Called whenever the form's values diverge from its initial values. Used
    * by the modal to decide whether to ask for confirmation on close
    * (FE-009). Defaults to a no-op.
    */
  onDirtyChange?: (dirty: boolean) => void;
}

export default function EntityFormModal({
  open,
  onClose,
  mode,
  objectKey,
  slug,
  recordId,
  fields,
  record,
  onSuccess,
  lookupOptions,
  objectLabels,
  size = 'lg',
  description,
  onDirtyChange: _onDirtyChange,
}: EntityFormModalProps) {
  const formId = useId();
  const [pending, setPending] = useState(false);
  const { showConfirm, dialog: confirmDialog } = useConfirm();

  // FE-009 — track current values vs initial values so we can ask the user
  // before discarding edits. The form pushes the latest values through
  // `onDirtyChange` (a sibling prop), and the modal keeps its own state of
  // the "current" snapshot. For edit/create flows we treat any non-empty
  // current-values record as a dirty signal.
  const [hasEdits, setHasEdits] = useState(false);
  // A record that takes pictures stays open after it is created, to add them.
  const [created, setCreated] = useState<{ id: string; values: Record<string, unknown> } | null>(null);
  const grants = useOptionalPermissions()?.grants;
  const extension = recordPageExtension(objectKey);

  const notify = useSavedNotice(objectKey);

  const handleSuccess = useCallback(
    (newRecordId: string, values: Record<string, unknown>) => {
      onSuccess?.(newRecordId);
      notify(newRecordId);
      if (mode === 'create' && takesPictures(objectKey, grants)) {
        setCreated({ id: newRecordId, values });
      } else {
        onClose();
      }
    },
    [onClose, onSuccess, notify, mode, objectKey, grants],
  );

  const finish = useCallback(() => {
    setCreated(null);
    onClose();
  }, [onClose]);

  const handleClose = useCallback(async () => {
    if (pending) return;
    if (hasEdits && mode === 'edit') {
      const ok = await showConfirm({
        title: 'Descartar cambios',
        message: '¿Descartar los cambios sin guardar?',
        confirmLabel: 'Descartar',
        cancelLabel: 'Seguir editando',
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  }, [pending, hasEdits, mode, showConfirm, onClose]);

  const singularRaw = singularLabelEs(objectKey, objectLabels);
  const singular =
    singularRaw.charAt(0).toUpperCase() + singularRaw.slice(1);
  const verb = mode === 'create' ? 'Crear' : 'Editar';
  const title = `${verb} ${singular}`;
  const primaryLabel = mode === 'create' ? `Crear ${singular}` : 'Guardar cambios';

  if (open && created && extension) {
    return (
      <Modal
        description="Ya quedó creado. Agregale fotos ahora o más tarde desde su ficha."
        open
        onClose={finish}
        title={`Fotos del ${singularRaw}`}
        size={size}
        footer={
          <div className="flex justify-end">
            <button type="button" onClick={finish} className={recordActionClass('primary')}>
              Listo
            </button>
          </div>
        }
      >
        <div className="-mx-5">
          <EntityExtension
            objectKey={extension}
            context="created"
            recordId={created.id}
            recordData={created.values}
            onUnavailable={finish}
          />
        </div>
      </Modal>
    );
  }

  const footer = (
    <div
      className="flex items-center justify-end gap-3"
      data-testid="entity-form-actions"
    >
      <button
        type="button"
        onClick={handleClose}
        disabled={pending}
        data-testid="entity-form-cancel"
        className="px-5 py-3 text-base font-semibold text-text-muted hover:text-text-main hover:bg-surface rounded-md transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        disabled={pending}
        aria-busy={pending}
        data-testid="entity-form-submit"
        className="inline-flex items-center gap-2 px-6 py-3 bg-primary text-white rounded-md text-base font-semibold shadow-modal hover:bg-primary/90 hover:scale-[1.015] active:scale-[0.985] transition-all duration-150 ease-out disabled:opacity-50 disabled:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
      >
        {pending ? (
          <>
            <Check className="size-5" aria-hidden="true" />
            Guardando…
          </>
        ) : mode === 'create' ? (
          <>
            <Plus className="size-5" aria-hidden="true" />
            {primaryLabel}
          </>
        ) : (
          primaryLabel
        )}
      </button>
    </div>
  );

  return (
    <Modal
      description={description ?? `Modificá los campos del ${singular} y guardá los cambios.`}
      open={open}
      onClose={handleClose}
      title={title}
      size={size}
      footer={footer}
    >
      <EntityForm
        objectKey={objectKey}
        slug={slug}
        recordId={recordId}
        mode={mode}
        fields={fields}
        record={record}
        lookupOptions={lookupOptions}
        onSuccess={handleSuccess}
        onPendingChange={setPending}
        onDirtyChange={setHasEdits}
        formId={formId}
        inModal
      />
          {confirmDialog}
    </Modal>
  );
}
