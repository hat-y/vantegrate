'use client';

import { forwardRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { deleteEntity } from './DeleteEntityButton.actions';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { deleteQuestion, removedOne, restoredOne } from '@/core/lib/registry/newWords';
import { restoreEntity } from './RestoreEntityButton.actions';
import { listAsLeft } from './listReturn';

export interface DeleteEntityButtonProps {
  apiName: string;
  recordId: string;
  label?: string;
  variant?: 'link' | 'button' | 'menu';
  /** The singular name of the object, as the schema says it. */
  noun?: string;
  /** On the page of the record: its list, where the person goes, since the page is gone. */
  listHref?: string;
}

const VARIANT_CLASSES = {
  link: 'text-status-danger hover:underline disabled:opacity-50',
  button:
    'px-3 py-2 text-sm font-medium text-status-danger border border-status-danger/30 rounded-md hover:bg-status-danger-soft transition-colors disabled:opacity-50',
  menu: 'block w-full px-3 py-2 text-left text-sm text-status-danger hover:bg-status-danger-soft/60 transition-colors disabled:opacity-50',
} as const;

const DeleteEntityButton = forwardRef<HTMLButtonElement, DeleteEntityButtonProps>(
  function DeleteEntityButton(
    {
      apiName,
      recordId,
      label = 'Eliminar',
      variant = 'button',
      noun,
      listHref,
    },
    ref,
  ) {
    const router = useRouter();
    const { showConfirm, dialog } = useConfirm();
    const { toast } = useToast();
    const [isDeleting, setIsDeleting] = useState(false);

    const singular = (noun ?? 'registro').toLocaleLowerCase('es');

    /** Runs from the notice, when this button may be gone already. */
    async function undo() {
      // The notice with «Deshacer» is gone by now: this one offers the try again.
      const failed = (description: string) =>
        toast({
          type: 'error',
          title: 'No se pudo restaurar',
          description,
          action: { label: 'Reintentar', onClick: () => void undo() },
        });
      try {
        const result = await restoreEntity({ apiName, recordId });
        if (result?.error) return failed(result.error);
        toast({ type: 'success', title: restoredOne(singular) });
        router.refresh();
      } catch (error: unknown) {
        failed(userMessage(error, 'Revisá tu conexión e intentá de nuevo.'));
      }
    }

    async function handleDelete() {
      const ok = await showConfirm({
        title: `Eliminar ${singular}`,
        message: deleteQuestion(singular),
        confirmLabel: 'Eliminar',
        cancelLabel: 'Cancelar',
        destructive: true,
      });
      if (!ok) return;

      setIsDeleting(true);
      try {
        const result = await deleteEntity({ apiName, recordId });
        if (result?.error) {
          toast({ type: 'error', title: 'No se pudo eliminar', description: result.error });
          return;
        }
        toast({
          type: 'success',
          title: removedOne(singular),
          action: { label: 'Deshacer', onClick: () => void undo() },
        });
        // Replaced, not pushed: Back must not return to a page that no longer exists.
        if (listHref) router.replace(listAsLeft(listHref));
        router.refresh();
      } catch (error: unknown) {
        toast({
          type: 'error',
          title: 'No se pudo eliminar',
          description: userMessage(error, 'Revisá tu conexión e intentá de nuevo.'),
        });
      } finally {
        setIsDeleting(false);
      }
    }

    return (
      <>
        <button
          ref={ref}
          type="button"
          role={variant === 'menu' ? 'menuitem' : undefined}
          onClick={handleDelete}
          disabled={isDeleting}
          aria-busy={isDeleting}
          className={VARIANT_CLASSES[variant]}
          data-testid="delete-entity-button"
        >
          {isDeleting ? 'Eliminando…' : label}
        </button>
        {dialog}
      </>
    );
  },
);

export default DeleteEntityButton;
