import React from 'react';
import { setupBtn, setupBtnPrimary } from '../ui';

export function WindowActions({ formId, pending, onCancel }: { formId: string; pending: boolean; onCancel: () => void }) {
  return (
    <>
      <button type="button" className={setupBtn} onClick={onCancel} disabled={pending}>
        Cancelar
      </button>
      <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
        {pending ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  );
}
