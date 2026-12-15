'use client';

import React, { useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import { setupBtn, setupBtnPrimary } from '../ui';

export type AssignKind = 'set' | 'group';
export interface AssignOption {
  key: string;
  label: string;
  line: string;
}

const KINDS: { kind: AssignKind; label: string; none: string }[] = [
  { kind: 'set', label: 'Un conjunto', none: 'No quedan conjuntos para sumar.' },
  { kind: 'group', label: 'Un grupo', none: 'No quedan grupos para sumar.' },
];

/** Picks one group or one set to give to the person; assigning is the caller's job. */
export function AssignModal({
  options,
  busy,
  onAssign,
  onClose,
}: {
  options: Record<AssignKind, AssignOption[]>;
  busy: boolean;
  onAssign: (kind: AssignKind, option: AssignOption) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<AssignKind>('set');
  const [pick, setPick] = useState<string | null>(null);
  const list = options[kind];
  const chosen = list.find((o) => o.key === pick);

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title="Asignar permisos"
      description="Elegí un conjunto o un grupo para sumarle a esta persona."
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={setupBtn} onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={!chosen || busy}
            onClick={() => chosen && onAssign(kind, chosen)}
          >
            Asignar
          </button>
        </div>
      }
    >
      <div className="space-y-3 py-1">
        <div
          role="group"
          aria-label="Qué querés asignar"
          className="inline-flex overflow-hidden rounded-lg border border-border-subtle"
        >
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              aria-pressed={kind === k.kind}
              onClick={() => {
                setKind(k.kind);
                setPick(null);
              }}
              className="min-h-9 border-r border-border-subtle px-3 text-sm font-semibold text-text-muted last:border-r-0 hover:bg-surface-alt aria-pressed:bg-primary aria-pressed:text-white"
            >
              {k.label}
            </button>
          ))}
        </div>
        {list.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border-subtle p-4 text-center text-sm text-text-muted">
            <b className="block text-text-main">Ya tiene todo asignado</b>
            {KINDS.find((k) => k.kind === kind)!.none}
          </p>
        ) : (
          <div role="radiogroup" aria-label="Opciones para asignar" className="space-y-2">
            {list.map((o) => (
              <label
                key={o.key}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-border-subtle p-3 hover:border-border-strong has-[:checked]:border-primary has-[:checked]:bg-primary-soft"
              >
                <input
                  type="radio"
                  name="assign-option"
                  checked={pick === o.key}
                  onChange={() => setPick(o.key)}
                  className="mt-1 accent-primary"
                />
                <span className="min-w-0 text-sm">
                  <b className="block text-text-main">{o.label}</b>
                  <span className="block text-text-muted">{o.line}</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
