'use client';

import React, { useId, useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import { userMessage } from '@/core/lib/errors/userError';
import { formatAuditDate } from '../permissions/formatAuditDate';
import { DraftModal, SetupField, setupBtn, setupBtnPrimary, setupInput } from './ui';

export interface MetaWindowProps {
  /** Internal name and last change: shown, never edited. */
  internalName: string;
  modifiedBy?: string;
  updatedAt?: string;
  label: string;
  description: string;
  /** Says what the window is about. */
  about: string;
  /** A set of the system: everything is only shown. */
  readOnly?: boolean;
  /** Saves the name and description, nothing else. A rejection keeps the window open. */
  onSave: (label: string, description: string | null) => Promise<void>;
  onClose: () => void;
}

const TITLE = 'Nombre y descripción';

/** The window that «Editar» opens next to the title of a set or a group. */
export function MetaWindow(props: MetaWindowProps) {
  const { internalName, modifiedBy, updatedAt, about, readOnly, onClose } = props;
  const formId = useId();
  // What was on screen when it opened.
  const [before] = useState({ label: props.label, description: props.description });
  const [label, setLabel] = useState(before.label);
  const [description, setDescription] = useState(before.description);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = !label.trim();
  const dirty = label.trim() !== before.label.trim() || description.trim() !== before.description.trim();

  const data = (
    <p className="border-t border-border-subtle pt-3 text-sm text-text-muted [overflow-wrap:anywhere]" suppressHydrationWarning>
      <span>Nombre interno</span> <span className="font-mono text-text-main">{internalName}</span>
      {modifiedBy?.trim() ? ` · Modificado por ${modifiedBy.trim()}` : ''}
      {updatedAt ? ` · ${formatAuditDate(updatedAt)}` : ''}
    </p>
  );

  if (readOnly) {
    return (
      <Modal
        open
        onClose={onClose}
        title={TITLE}
        description={about}
        size="sm"
        mobileSheet
        footer={
          <div className="flex justify-end max-sm:[&>*]:flex-1">
            <button type="button" className={setupBtn} onClick={onClose}>
              Cerrar
            </button>
          </div>
        }
      >
        <div className="space-y-4 py-1 text-sm [overflow-wrap:anywhere]">
          <dl className="space-y-3">
            <div>
              <dt className="font-semibold text-text-main">Nombre</dt>
              <dd className="text-text-muted">{before.label}</dd>
            </div>
            <div>
              <dt className="font-semibold text-text-main">Descripción</dt>
              <dd className="whitespace-pre-line text-text-muted">{before.description || 'Sin descripción.'}</dd>
            </div>
          </dl>
          {data}
        </div>
      </Modal>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || empty) return;
    if (!dirty) return onClose();
    setPending(true);
    setError(null);
    try {
      await props.onSave(label.trim(), description.trim() || null);
      onClose();
    } catch (err) {
      setError(userMessage(err, 'No se pudo guardar el nombre y la descripción. Intentá de nuevo.'));
      setPending(false);
    }
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={pending ? () => {} : onClose}
      title={TITLE}
      description={about}
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} disabled={pending} onClick={close}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Guardando…' : 'Guardar'}
          </button>
        </>
      )}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
        <SetupField id={`${formId}-label`} label="Nombre" error={empty ? 'El nombre no puede quedar vacío.' : undefined}>
          {(aria) => (
            <input {...aria} className={setupInput} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
          )}
        </SetupField>
        <SetupField id={`${formId}-description`} label="Descripción">
          {(aria) => (
            <textarea
              {...aria}
              rows={4}
              className={`${setupInput} min-h-24 resize-y`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </SetupField>
        {data}
      </form>
    </DraftModal>
  );
}
