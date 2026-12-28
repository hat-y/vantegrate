'use client';

import React, { useId, useState } from 'react';
import type { LabCaseGroup } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';

export const GROUP_LABEL: Record<string, string> = { improve: 'Para mejorar', reserved: 'Reservado' };

/** Others that a write moved: two groups of one supplier always end in «Para mejorar». */
export function othersMoved(count: number): string {
  if (count === 0) return '';
  return count === 1
    ? ' Otro caso del mismo proveedor pasó a «Para mejorar».'
    : ` Otros ${count} casos del mismo proveedor pasaron a «Para mejorar».`;
}

export function movedToo(alsoChanged: number): string {
  if (alsoChanged === 0) return 'Grupo cambiado.';
  return alsoChanged === 1
    ? 'Grupo cambiado. También cambió 1 caso más del mismo proveedor.'
    : `Grupo cambiado. También cambiaron ${alsoChanged} casos más del mismo proveedor.`;
}

export function GroupHelp() {
  return (
    <div className="max-w-[56ch] space-y-1 text-sm text-text-muted">
      <p>Para mejorar: las mirás para ajustar el agente.</p>
      <p>Reservados: no las uses para ajustar; con ellas se decide si conviene cambiar de modelo.</p>
      <p>El grupo se asigna solo.</p>
    </div>
  );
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
        <GroupHelp />
        <SetupField id={`${id}-group`} label="Grupo">
          {(aria) => (
            <select {...aria} className={setupInput} value={group} onChange={(e) => setGroup(e.target.value as LabCaseGroup)}>
              <option value="improve">Para mejorar</option>
              <option value="reserved">Reservado</option>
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
