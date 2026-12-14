'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import type { PermissionSetDto } from '../../permissions/types';
import { SetupSection, setupBtn, setupBtnPrimary } from '../ui';

const selectClass =
  'min-h-11 min-w-48 rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9';

export interface IncludedSetsSectionProps {
  /** Keys of the sets the draft includes, in display order. */
  includedKeys: string[];
  /** Every set of the tenant (`null` while it loads or if it failed). */
  allSets: PermissionSetDto[] | null;
  failed: boolean;
  onRetry: () => void;
  /** Labels known for a key even if `allSets` has not arrived (the group's saved components). */
  knownLabels: Record<string, string>;
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
  /** Taking a set out needs the sets and the exception loaded. */
  removeDisabled?: boolean;
  removeBlockedReason?: string | null;
}

/** «Conjuntos incluidos»: the sets whose permissions every person of the group receives. */
export function IncludedSetsSection({
  includedKeys,
  allSets,
  failed,
  onRetry,
  knownLabels,
  onAdd,
  onRemove,
  removeDisabled = false,
  removeBlockedReason = null,
}: IncludedSetsSectionProps) {
  const [choice, setChoice] = useState('');
  const available = (allSets ?? []).filter((s) => !includedKeys.includes(s.key));
  // A stale pick falls back to the first available set; no effect needed.
  const pick = available.some((s) => s.key === choice) ? choice : (available[0]?.key ?? '');
  const byKey = new Map((allSets ?? []).map((s) => [s.key, s]));

  return (
    <SetupSection
      id="conjuntos-incluidos"
      title="Conjuntos incluidos"
      hint="Las personas del grupo reciben los permisos de todos estos conjuntos."
    >
      {failed ? (
        <div role="alert" className="space-y-3 rounded-xl border border-status-danger/40 bg-status-danger/10 p-4 text-sm text-status-danger">
          <p>No se pudieron cargar los conjuntos de permisos.</p>
          <button type="button" className={setupBtn} onClick={onRetry}>
            Reintentar
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="psg-add-set" className="mb-1 block text-sm font-semibold text-text-main">
            Conjunto para agregar
          </label>
          <select
            id="psg-add-set"
            value={pick}
            onChange={(e) => setChoice(e.target.value)}
            disabled={allSets === null || available.length === 0}
            className={selectClass}
          >
            {available.length === 0 ? (
              <option value="">{allSets === null ? 'Cargando…' : 'No quedan conjuntos para agregar'}</option>
            ) : (
              available.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))
            )}
          </select>
        </div>
        <button
          type="button"
          className={setupBtnPrimary}
          disabled={!pick}
          onClick={() => {
            onAdd(pick);
            setChoice('');
          }}
        >
          Agregar conjunto
        </button>
      </div>

      {removeBlockedReason ? <p className="text-sm text-status-danger">{removeBlockedReason}</p> : null}

      {includedKeys.length === 0 ? (
        <p className="text-sm text-text-muted">Este grupo no tiene conjuntos todavía. Agregá uno para darle permisos.</p>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {includedKeys.map((key) => {
            const set = byKey.get(key);
            const label = set?.label ?? knownLabels[key] ?? key;
            return (
              <li key={key} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <Link
                    href={`/setup/administracion/permission-sets?key=${encodeURIComponent(key)}`}
                    className="font-semibold text-primary hover:underline"
                  >
                    {label}
                  </Link>
                  {set?.description?.trim() ? (
                    <span className="block text-sm text-text-muted">{set.description}</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className={`${setupBtn} text-status-danger`}
                  aria-label={`Quitar «${label}» del grupo`}
                  disabled={removeDisabled}
                  onClick={() => onRemove(key)}
                >
                  Quitar
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SetupSection>
  );
}
