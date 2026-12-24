'use client';

import React, { useState } from 'react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import Modal from '@/core/components/ui/Modal';

/**
 * A window with a form: closing it with unsaved changes asks first. The draft must live in the
 * component that renders this one, so it survives while the question is on screen.
 */
export function DraftModal({
  dirty,
  onClose,
  title,
  description,
  footer,
  children,
  size = 'sm',
}: {
  dirty: boolean;
  onClose: () => void;
  title: string;
  description: string;
  footer: (close: () => void) => React.ReactNode;
  children: React.ReactNode;
  size?: 'sm' | 'md';
}) {
  const [asking, setAsking] = useState(false);
  const close = () => (dirty ? setAsking(true) : onClose());
  return (
    <>
      <Modal
        open={!asking}
        onClose={close}
        title={title}
        description={<span className="block max-w-[56ch]">{description}</span>}
        size={size}
        mobileSheet
        footer={<div className="flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">{footer(close)}</div>}
      >
        {children}
      </Modal>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onCancel={() => setAsking(false)}
        onConfirm={onClose}
        title="Descartar cambios"
        description="Hay cambios sin guardar."
        message="Si cerrás la ventana, los cambios que hiciste se pierden."
        confirmLabel="Descartar"
        cancelLabel="Seguir editando"
        destructive
      />
    </>
  );
}
