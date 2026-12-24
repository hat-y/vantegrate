'use client';

import React, { useId } from 'react';
import { DraftModal } from '../ui/DraftModal';
import { setupBtn, setupBtnPrimary } from '../ui';

/** A window with one form: «Cancelar» and the button that sends it stay at the bottom. */
export function FormWindow({
  title,
  description,
  submit,
  pending,
  dirty,
  onClose,
  onSubmit,
  children,
}: {
  dirty: boolean;
  title: string;
  description: string;
  submit: string;
  pending: boolean;
  onClose: () => void;
  onSubmit: () => void;
  children: React.ReactNode;
}) {
  const formId = useId();
  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title={title}
      description={description}
      size="md"
      footer={() => (
        <>
          <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={`${setupBtnPrimary} max-sm:flex-1`} disabled={pending}>
            {submit}
          </button>
        </>
      )}
    >
      <form
        id={formId}
        noValidate
        className="space-y-3 py-1"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
      </form>
    </DraftModal>
  );
}
