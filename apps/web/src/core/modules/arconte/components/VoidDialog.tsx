'use client';

import { useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import { Btn, FOCUS } from './ui';

const MAX_REASON = 500;

/** «Anular documento»: the reason is required and the act cannot be undone. */
export default function VoidDialog({
  open,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Anular documento"
      size="sm"
      mobileSheet
      description="Queda guardado, pero deja de sumar en los totales. En tu sistema contable tenés que anularlo aparte."
      footer={
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancelar</Btn>
          <Btn variant="danger" disabled={!trimmed || busy} onClick={() => onConfirm(trimmed)}>
            Anular documento
          </Btn>
        </div>
      }
    >
      <label className="record-form block text-sm font-semibold">
        Motivo
        <textarea
          value={reason}
          required
          maxLength={MAX_REASON}
          rows={3}
          onChange={(ev) => setReason(ev.target.value)}
          className={`mt-1 w-full rounded-md border border-border-subtle bg-surface p-3 text-sm font-normal ${FOCUS}`}
        />
      </label>
    </Modal>
  );
}
