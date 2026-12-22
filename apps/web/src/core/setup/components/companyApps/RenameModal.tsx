'use client';

import React, { useId, useState } from 'react';
import { DraftModal } from '../emailMailboxes/DraftModal';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '../ui';

/** Window to rename an app or a screen. An empty or unchanged name closes without sending. */
export function RenameModal({
  current,
  onSave,
  onClose,
}: {
  current: string;
  /** Resolves why the name was refused, or `null`. */
  onSave: (label: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const formId = useId();
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = value.trim();
    if (!label || label === current) return onClose();
    setPending(true);
    setError(null);
    const refused = await onSave(label);
    setPending(false);
    if (refused) setError(refused);
    else onClose();
  };

  return (
    <DraftModal
      dirty={value !== current}
      onClose={onClose}
      title="Cambiar nombre"
      description={`El nombre nuevo de «${current}» vale para toda la empresa.`}
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} onClick={close} disabled={pending}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Guardando…' : 'Guardar'}
          </button>
        </>
      )}
    >
      <form id={formId} onSubmit={submit} noValidate className="py-1">
        <SetupField id={`${formId}-name`} label="Nombre" error={error ?? undefined}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={80}
              value={value}
              disabled={pending}
              onChange={(event) => setValue(event.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>
      </form>
    </DraftModal>
  );
}
