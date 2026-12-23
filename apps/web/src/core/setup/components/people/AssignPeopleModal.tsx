'use client';

import React, { useState } from 'react';
import Modal from '@/core/components/ui/Modal';
import { Avatar } from '@/core/components/ui/Avatar';
import type { AssignableUserDto } from '../../permissions/types';
import { SetupSearch, setupBtn, setupBtnPrimary } from '../ui';
import { nameOf } from './usePeopleActions';

/** «Asignar personas»: pick the people and assign them together. */
export function AssignPeopleModal({
  itemLabel,
  candidates,
  busy,
  onAssign,
  onClose,
}: {
  itemLabel: string;
  /** Active people who do not have the set assigned to them. */
  candidates: AssignableUserDto[];
  busy: boolean;
  onAssign: (users: AssignableUserDto[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const q = query.trim().toLowerCase();
  // Whoever is picked stays in the list: nobody is assigned out of sight.
  const shown = candidates.filter((u) => picked.has(u.id) || !q || `${u.displayName} ${u.email}`.toLowerCase().includes(q));
  const chosen = candidates.filter((u) => picked.has(u.id));

  return (
    <Modal
      open
      mobileSheet
      size="sm"
      onClose={onClose}
      title="Asignar personas"
      description={`«${itemLabel}» se suma a lo que ya tienen.`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={setupBtn} onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={busy || chosen.length === 0}
            onClick={() => onAssign(chosen)}
          >
            Asignar{chosen.length > 1 ? ` (${chosen.length})` : ''}
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-2 py-1">
        <div className="flex">
          <SetupSearch id="ps-assign-pick" label="Buscar por nombre o correo" placeholder="Buscar por nombre o correo" value={query} onChange={setQuery} />
        </div>
        {shown.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">
            {candidates.length === 0 ? 'Todas las personas activas ya lo tienen asignado.' : 'Ninguna persona coincide.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {shown.map((u) => (
              <li key={u.id}>
                <label className="flex min-h-14 items-center gap-3 rounded-lg border border-border-subtle px-4 py-2">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    aria-label={nameOf(u)}
                    checked={picked.has(u.id)}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(u.id);
                      else next.delete(u.id);
                      setPicked(next);
                    }}
                  />
                  <Avatar name={u.displayName} email={u.email} photoUrl={u.photoUrl} />
                  <span className="min-w-0 text-sm">
                    <span className="block text-text-main">{nameOf(u)}</span>
                    <span className="block truncate text-text-muted">{u.email}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
