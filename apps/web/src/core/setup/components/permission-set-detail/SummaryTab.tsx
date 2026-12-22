'use client';

import React from 'react';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import type { PermissionSetDto } from '../../permissions/types';
import { SetupField, SetupSection, setupInput } from '../ui';
import { AbilitiesSection } from '../abilities/AbilitiesSection';
import type { Abilities } from '../abilities/model';

export interface SummaryTabProps {
  set: PermissionSetDto;
  abilities: Abilities;
  /** Set when a catalogue the abilities come from could not be loaded. */
  onRetryAbilities?: () => void;
  label: string;
  description: string;
  onLabelChange: (next: string) => void;
  onDescriptionChange: (next: string) => void;
}

/** «Resumen»: what the draft lets the set do (generated, never typed) and the set's own data. */
export function SummaryTab({ set, abilities, onRetryAbilities, label, description, onLabelChange, onDescriptionChange }: SummaryTabProps) {
  const modifiedBy = set.lastModifiedBy?.trim();
  const labelError = label.trim() ? undefined : 'El nombre no puede quedar vacío.';
  return (
    <div className="space-y-4">
      <AbilitiesSection
        hint="Se genera solo a partir de «Datos» y «Apps y acciones»: no se escribe a mano."
        abilities={abilities}
        onRetry={onRetryAbilities}
        emptyText="Todavía no tiene permisos. Elegilos en «Datos» y en «Apps y acciones»."
      />

      <SetupSection id="datos-del-conjunto" title="Datos del conjunto">
        <div className="grid gap-4 md:grid-cols-2">
          <SetupField id="ps-meta-label" label="Nombre" error={labelError}>
            {(aria) => (
              <input
                {...aria}
                className={setupInput}
                value={label}
                onChange={(e) => onLabelChange(e.target.value)}
                autoComplete="off"
              />
            )}
          </SetupField>
          <SetupField id="ps-meta-description" label="Descripción">
            {(aria) => (
              <textarea
                {...aria}
                rows={3}
                className={`${setupInput} min-h-20 resize-y`}
                value={description}
                onChange={(e) => onDescriptionChange(e.target.value)}
              />
            )}
          </SetupField>
        </div>
        <p className="border-t border-border-subtle pt-3 text-sm text-text-muted" suppressHydrationWarning>
          <span>Nombre de API</span> <span className="font-mono text-text-main">{set.key}</span>
          {modifiedBy ? ` · Modificado por ${modifiedBy}` : ''}
          {set.updatedAt ? ` · ${formatAuditDate(set.updatedAt)}` : ''}
        </p>
      </SetupSection>
    </div>
  );
}
