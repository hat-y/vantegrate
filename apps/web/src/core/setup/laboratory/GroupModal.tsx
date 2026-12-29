'use client';

import React, { useId, useState } from 'react';
import type { LabCaseGroup } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';

export const GROUP_LABEL: Record<string, string> = { improve: 'Para ajustar', reserved: 'Para decidir' };

/** Others that a write moved: two groups of one supplier always end in «Para ajustar». */
export function othersMoved(count: number): string {
  if (count === 0) return '';
  return count === 1
    ? ' Otro caso del mismo proveedor pasó a «Para ajustar».'
    : ` Otros ${count} casos del mismo proveedor pasaron a «Para ajustar».`;
}

export function movedToo(alsoChanged: number): string {
  if (alsoChanged === 0) return 'Grupo cambiado.';
  return alsoChanged === 1
    ? 'Grupo cambiado. También cambió 1 caso más del mismo proveedor.'
    : `Grupo cambiado. También cambiaron ${alsoChanged} casos más del mismo proveedor.`;
}

export function GroupModal({
  initial,
  busy,
  error,
  onClose,
  onChange,
}: {
  initial: LabCaseGroup;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onChange: (group: LabCaseGroup) => void;
}) {
  const id = useId();
  const [group, setGroup] = useState(initial);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Cambiar grupo"
      description="Cambian también todos los casos del mismo proveedor."
      footer={
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">
          <button type="button" className={setupBtn} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={setupBtnPrimary} disabled={busy} onClick={() => onChange(group)}>
            Cambiar
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <SetupField id={`${id}-group`} label="Grupo">
          {(aria) => (
            <select {...aria} className={setupInput} value={group} onChange={(e) => setGroup(e.target.value as LabCaseGroup)}>
              <option value="reserved">{GROUP_LABEL.reserved}</option>
              <option value="improve">{GROUP_LABEL.improve}</option>
            </select>
          )}
        </SetupField>
        {error ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
