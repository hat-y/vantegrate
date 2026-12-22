'use client';

import React, { useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import { SetupSearch, setupBtn, setupBtnPrimary } from '../ui';
import { OptionCard } from './OptionCard';

export type AssignKind = 'set' | 'group';
export interface AssignOption {
  key: string;
  label: string;
  line: string;
}

const KINDS: { kind: AssignKind; label: string; none: string }[] = [
  { kind: 'set', label: 'Conjuntos', none: 'No quedan conjuntos para sumar.' },
  { kind: 'group', label: 'Grupos', none: 'No quedan grupos para sumar.' },
];

const fold = (text: string) => text.trim().toLocaleLowerCase('es');

/** Picks one group or one set to give to the person; assigning is the caller's job. */
export function AssignModal({
  name,
  options,
  busy,
  onAssign,
  onClose,
}: {
  /** Who receives it, as said in the description. */
  name: string;
  options: Record<AssignKind, AssignOption[]>;
  busy: boolean;
  onAssign: (kind: AssignKind, option: AssignOption) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [pick, setPick] = useState<{ kind: AssignKind; option: AssignOption } | null>(null);
  const none = KINDS.every((k) => options[k.kind].length === 0);
  const found = KINDS.map((k) => ({
    ...k,
    list: options[k.kind].filter((o) => fold(o.label).includes(fold(query))),
  }));

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title="Asignar permisos"
      description={`Se suman a los que ${name} ya tiene.`}
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end gap-3 [&>button]:max-sm:flex-1">
          <button type="button" className={setupBtn} onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={!pick || busy}
            onClick={() => pick && onAssign(pick.kind, pick.option)}
          >
            Asignar
          </button>
        </div>
      }
    >
      <div className="space-y-4 py-1">
        {none ? (
          <p className="rounded-lg border border-dashed border-border-subtle p-4 text-center text-sm text-text-muted">
            <b className="block text-text-main">Ya tiene todo asignado</b>
            No quedan conjuntos ni grupos para sumar.
          </p>
        ) : (
          <>
            <div className="flex">
              <SetupSearch
                id="assign-find"
                label="Buscar un conjunto o un grupo"
                placeholder="Buscar un conjunto o un grupo"
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setPick(null);
                }}
              />
            </div>
            {found.every((k) => k.list.length === 0) ? (
              <p className="text-sm text-text-muted">Nada coincide con la búsqueda.</p>
            ) : (
              found.map((k) =>
                k.list.length === 0 && query ? null : (
                  <div key={k.kind} role="radiogroup" aria-labelledby={`assign-${k.kind}`} className="space-y-2">
                    <h3 id={`assign-${k.kind}`} className="text-sm font-semibold text-text-main">
                      {k.label}
                    </h3>
                    {k.list.length === 0 ? (
                      <p className="text-sm text-text-muted">{k.none}</p>
                    ) : (
                      k.list.map((o) => (
                        <OptionCard
                          key={o.key}
                          type="radio"
                          name="assign-option"
                          label={o.label}
                          line={o.line}
                          checked={pick?.kind === k.kind && pick.option.key === o.key}
                          onChange={() => setPick({ kind: k.kind, option: o })}
                        />
                      ))
                    )}
                  </div>
                ),
              )
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
