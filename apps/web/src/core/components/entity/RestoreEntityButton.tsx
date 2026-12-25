'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { restoreEntity } from './RestoreEntityButton.actions';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';

// ---------------------------------------------------------------------------
// RestoreEntityButton.tsx
//
// Pairs with DeleteEntityButton.tsx so a deleted record can be brought back
// from the Recycle Bin of its list (the detail of a deleted record is 404). The backend
// hard-fails restoration on a non-deleted record (RECORD_NOT_ACTIVE_DELETED,
// 409); we surface that message verbatim so the user understands why the
// button was a no-op.
//
// The button is intentionally the inverse of DeleteEntityButton:
//   - Confirm dialog is opt-in (default YES, not NO) — accidentally clicking
//     Restore is much cheaper than Restore-then-quiet-undo-from-the-list.
//   - Same disabled-while-pending state pattern.
//   - aria-busy is wired up so screen readers announce the in-flight state.
// ---------------------------------------------------------------------------

export interface RestoreEntityButtonProps {
  apiName: string;
  recordId: string;
  label?: string;
  variant?: 'link' | 'button';
  /** Called after the backend confirmed the restore (the Recycle Bin drops the row). */
  onRestored?: () => void;
}

const VARIANT_CLASSES = {
  link: 'inline-flex min-h-11 items-center sm:min-h-9 text-emerald-700 hover:underline disabled:opacity-50',
  button:
    'inline-flex min-h-11 items-center sm:min-h-9 px-3 py-2 text-sm font-medium text-emerald-700 border border-emerald-200 rounded hover:bg-emerald-50 transition-colors disabled:opacity-50',
} as const;

export default function RestoreEntityButton({
  apiName,
  recordId,
  label = 'Restaurar',
  variant = 'button',
  onRestored,
}: RestoreEntityButtonProps) {
  const router = useRouter();
  const { showConfirm, dialog } = useConfirm();
  const { toast } = useToast();
  const [isRestoring, setIsRestoring] = useState(false);

  async function handleRestore() {
    const ok = await showConfirm({
      title: 'Restaurar registro',
      message: '¿Restaurar este registro? Volverá a aparecer en el listado.',
      confirmLabel: 'Restaurar',
      cancelLabel: 'Cancelar',
    });
    if (!ok) return;

    setIsRestoring(true);
    try {
      const result = await restoreEntity({ apiName, recordId });
      if (result?.error) {
        toast({ type: 'error', title: 'No se pudo restaurar el registro', description: result.error });
        return;
      }
      toast({
        type: 'success',
        title: 'Registro restaurado',
        description: 'Volvió al listado activo.',
      });
      onRestored?.();
      router.refresh();
    } catch (error: unknown) {
      toast({
        type: 'error',
        title: 'No se pudo restaurar el registro',
        description: userMessage(error, 'Revisá tu conexión e intentá de nuevo.'),
      });
    } finally {
      setIsRestoring(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleRestore}
        disabled={isRestoring}
        aria-busy={isRestoring}
        className={VARIANT_CLASSES[variant]}
      >
        {isRestoring ? 'Restaurando…' : label}
      </button>
      {dialog}
    </>
  );
}