'use client';

import { forwardRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { deleteEntity } from './DeleteEntityButton.actions';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';

export interface DeleteEntityButtonProps {
  apiName: string;
  recordId: string;
  label?: string;
  variant?: 'link' | 'button' | 'menu';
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
    },
    ref,
  ) {
    const router = useRouter();
    const { showConfirm, dialog } = useConfirm();
    const { toast } = useToast();
    const [isDeleting, setIsDeleting] = useState(false);

    async function handleDelete() {
      const ok = await showConfirm({
        title: 'Eliminar registro',
        message:
          '¿Eliminar este registro? Podrás restaurarlo desde el listado o esta misma pantalla.',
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
          title: 'Registro eliminado',
          description: 'Podés restaurarlo cuando quieras.',
        });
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
