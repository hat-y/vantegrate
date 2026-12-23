'use client';

import React, { useId } from 'react';
import Modal from '@/core/components/ui/Modal';
import { setupBtn, setupBtnPrimary } from '../ui';

/** A window with one form: «Cancelar» and the button that sends it stay at the bottom. */
export function FormWindow({
  title,
  description,
  submit,
  pending,
  onClose,
  onSubmit,
  children,
}: {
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
    <Modal
      open
      onClose={onClose}
      title={title}
      description={<span className="block max-w-[56ch]">{description}</span>}
      size="md"
      mobileSheet
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={`${setupBtnPrimary} max-sm:flex-1`} disabled={pending}>
            {submit}
          </button>
        </div>
      }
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
    </Modal>
  );
}
