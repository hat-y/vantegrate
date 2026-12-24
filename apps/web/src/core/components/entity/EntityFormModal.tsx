'use client';

/**
 * The window that creates or edits a record: its title and buttons stay in sight, ⌘ or Ctrl+Enter
 * saves, and it does not close over something typed without asking.
 */

import { useCallback, useId, useRef, useState } from 'react';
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
import { useKeyboard, withMod } from '@/core/lib/shortcuts';
import { isFeminine, newOne } from '@/core/lib/registry/newWords';
import { editLayout } from '@/core/lib/registry/formLayout';
import { useExcludedFields } from '@/core/lib/registry/useExcludedFields';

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
  /** Read aloud with the title; the window shows none of its own. */
  description?: string;
}

/** An edit window with more than this many fields uses the wide size. */
const NARROW_EDIT = 6;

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
  description,
}: EntityFormModalProps) {
  const formId = useId();
  const [pending, setPending] = useState(false);
  const { showConfirm, dialog: confirmDialog } = useConfirm();

  // FE-009: the form says when something was typed, so closing asks first.
  const [hasEdits, setHasEdits] = useState(false);
  const [lost, setLost] = useState(false);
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

  const excluded = useExcludedFields(objectKey, fields);
  const keyboard = useKeyboard();
  // Where the person was typing: «Seguir editando» goes back there.
  const lastField = useRef<HTMLElement | null>(null);

  const finish = useCallback(() => {
    setCreated(null);
    onClose();
  }, [onClose]);

  const handleClose = useCallback(async () => {
    if (pending) return;
    // What a field could not take is also something typed.
    if (hasEdits || document.getElementById(formId)?.querySelector('[data-problem]')) {
      // The question gives the focus back to what has it when it opens.
      lastField.current?.focus();
      const ok = await showConfirm({
        title: '¿Salir sin guardar?',
        description: 'Lo que escribiste en esta ventana todavía no se guardó.',
        message: 'Lo que escribiste se pierde.',
        confirmLabel: 'Salir sin guardar',
        cancelLabel: 'Seguir editando',
        destructive: true,
      });
      if (!ok) return;
    }
    setHasEdits(false);
    onClose();
  }, [pending, hasEdits, formId, showConfirm, onClose]);

  const singular = singularLabelEs(objectKey, objectLabels);
  const title = mode === 'create' ? newOne(singular) : `Editar ${singular}`;
  // After a lost answer the button says what pressing it risks.
  const primaryLabel =
    mode !== 'create' ? 'Guardar cambios' : lost ? 'Crear de todos modos' : `Crear ${singular}`;
  const fieldCount = editLayout(fields.filter((f) => !excluded.has(f.apiName))).reduce(
    (total, group) => total + group.fields.length,
    0,
  );
  const size =
    mode === 'edit'
      ? fieldCount > NARROW_EDIT ? 'edit' : 'form'
      : excluded.has('productId') ? 'lines' : 'form';

  if (open && created && extension) {
    return (
      <Modal
        // Another window: it takes the focus of its own.
        key="pictures"
        description="Ya quedó creado. Agregale fotos ahora o más tarde desde su ficha."
        open
        onClose={finish}
        title={`Fotos ${isFeminine(singular) ? 'de la' : 'del'} ${singular}`}
        size="form"
        mobileSheet
        footer={
          <div className="flex justify-end">
            <button type="button" onClick={finish} className={recordActionClass('primary')}>
              Listo
            </button>
          </div>
        }
      >
        <EntityExtension
          objectKey={extension}
          context="created"
          recordId={created.id}
          recordData={created.values}
          onUnavailable={finish}
        />
      </Modal>
    );
  }

  const shortcut = withMod(keyboard, 'Enter');
  const footer = (
    <div className="flex items-center justify-end gap-3" data-testid="entity-form-actions">
      {shortcut ? (
        <p className="mr-auto text-xs text-text-muted max-sm:hidden" data-testid="form-shortcut">
          <kbd className="rounded-md border border-border-strong bg-surface px-1.5 font-semibold">{shortcut}</kbd>{' '}
          guarda
        </p>
      ) : null}
      <button
        type="button"
        onClick={handleClose}
        disabled={pending}
        data-testid="entity-form-cancel"
        className="min-h-11 whitespace-nowrap rounded-lg px-5 text-base font-semibold text-text-main max-sm:px-3 hover:bg-surface disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-sm:flex-1"
      >
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        disabled={pending}
        aria-busy={pending}
        data-testid="entity-form-submit"
        className="min-h-11 whitespace-nowrap rounded-lg bg-primary px-5 max-sm:px-3 text-base font-semibold text-white hover:bg-primary/90 hover:scale-[1.015] active:scale-[0.985] transition-transform disabled:opacity-50 disabled:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 max-sm:flex-1"
      >
        {pending ? 'Guardando…' : primaryLabel}
      </button>
    </div>
  );

  return (
    <Modal
      description={
        description ?? (mode === 'create' ? 'Completá los datos y guardá.' : 'Cambiá lo que haga falta y guardá.')
      }
      hideDescription
      mobileSheet
      open={open}
      onClose={handleClose}
      title={title}
      size={size}
      footer={footer}
    >
      <div
        onFocus={({ currentTarget, target }) => {
          // A window over this one is a child in React and not on screen.
          if (currentTarget.contains(target) && target.matches('input, select, textarea')) lastField.current = target;
        }}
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
        onUnchanged={onClose}
        onLostAnswer={setLost}
        formId={formId}
        inModal
      />
      </div>
      {confirmDialog}
    </Modal>
  );
}
