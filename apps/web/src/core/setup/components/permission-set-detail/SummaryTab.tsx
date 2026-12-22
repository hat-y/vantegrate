'use client';

import React, { useState } from 'react';
import { Check, Copy, Lock, Trash2 } from 'lucide-react';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import type { PermissionSetDto } from '../../permissions/types';
import type { SummaryLine } from '../../users/summary';
import { SetupBoxRow, SetupField, SetupPanelColumns, SetupSection, setupBtn, setupInput } from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { AbilitiesSection } from '../abilities/AbilitiesSection';
import type { Abilities } from '../abilities/model';
import { MANAGED_LABEL } from '../permission-sets/ManagedBadge';
import { useSetPeople } from '../people/useSetPeople';
import type { SetFigures } from './summaryFigures';

const textButton =
  'inline-flex min-h-11 items-center rounded text-sm font-semibold text-primary underline decoration-panel-accent decoration-2 underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6';

function Figure({ value, label, hint, share }: { value: string; label: string; hint: string; share?: [number, number] }) {
  return (
    <div className="min-w-0">
      <p className="font-display text-3xl font-bold tabular-nums">{value}</p>
      <p className="mt-1 text-sm">{label}</p>
      {share ? (
        <span aria-hidden="true" className="mt-2 block h-2 rounded-full bg-panel-line">
          <span
            className="block h-2 rounded-full bg-panel-accent"
            style={{ width: `${share[1] > 0 ? (share[0] / share[1]) * 100 : 0}%` }}
          />
        </span>
      ) : null}
      <p className="mt-2 text-sm text-panel-muted [overflow-wrap:anywhere]">{hint}</p>
    </div>
  );
}

function Lines({ lines, empty }: { lines: SummaryLine[]; empty: string }) {
  if (lines.length === 0) return <p className="text-sm text-text-muted">{empty}</p>;
  return (
    <ul className="space-y-3">
      {lines.map(({ allowed, title, detail }) => {
        const Icon = allowed ? Check : Lock;
        return (
          <li key={title} className="flex items-start gap-3">
            <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${allowed ? 'text-primary' : 'text-text-muted'}`} />
            <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
              <span className="block text-text-main">{title}</span>
              {detail ? <span className="block text-text-muted">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export interface SummaryTabProps {
  set: PermissionSetDto;
  /** `null` while the catalogues load. */
  abilities: Abilities | null;
  figures: SetFigures | null;
  /** Set when a catalogue the abilities come from could not be loaded. */
  onRetryAbilities?: () => void;
  label: string;
  description: string;
  onLabelChange: (next: string) => void;
  onDescriptionChange: (next: string) => void;
  onEditPermissions: () => void;
  onClone: () => void;
  onDelete: () => void;
}

/** «Resumen»: what the draft lets the set do (generated, never typed) and the set's own data. */
export function SummaryTab(props: SummaryTabProps) {
  const { set, abilities, figures, onRetryAbilities, label, description } = props;
  const [detail, setDetail] = useState(false);
  const people = useSetPeople(set.key);
  const holders = people.data?.people;
  // The list of people is fresher than the total that came with the set.
  const count = holders && !people.data?.groupsFailed ? holders.length : (set.peopleTotal ?? holders?.length);
  const holderNames = holders?.map((p) => p.user.displayName) ?? [];
  const modifiedBy = set.lastModifiedBy?.trim();
  const managed = set.managedByRepo === true;
  const change = (
    <button type="button" className={textButton} onClick={props.onEditPermissions}>
      Cambiar
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={props.onClone}>
          <Copy className="size-4" aria-hidden="true" />
          Clonar
        </button>
        <button
          type="button"
          className={`${setupBtn} !text-status-danger max-sm:flex-1`}
          onClick={props.onDelete}
          disabled={managed}
          title={managed ? MANAGED_LABEL : undefined}
        >
          <Trash2 className="size-4" aria-hidden="true" />
          Eliminar
        </button>
      </div>

      {onRetryAbilities ? (
        <LoadFailure message="No se pudo calcular lo que puede hacer." onRetry={onRetryAbilities} />
      ) : !figures ? (
        <p aria-busy="true" className="min-h-screen text-sm text-text-muted">
          Calculando lo que puede hacer…
        </p>
      ) : (
        <>
          <SetupPanelColumns label="Resumen del conjunto">
            <Figure
              value={count === undefined ? '—' : String(count)}
              label={count === 1 ? 'Persona lo tiene' : 'Personas lo tienen'}
              hint={
                holderNames.length === 0
                  ? count
                    ? 'Mirá «Personas»'
                    : 'Todavía nadie'
                  : holderNames.length > 2
                    ? `${holderNames.slice(0, 2).join(', ')} y ${holderNames.length - 2} más`
                    : holderNames.join(' y ')
              }
            />
            <Figure
              value={`${figures.data.have} de ${figures.data.of}`}
              label="Datos que ve"
              share={[figures.data.have, figures.data.of]}
              hint={figures.data.names}
            />
            <Figure
              value={`${figures.apps.have} de ${figures.apps.of}`}
              label="Apps que abre"
              share={[figures.apps.have, figures.apps.of]}
              hint={figures.apps.names}
            />
            <Figure value={String(figures.sensitive.total)} label="Permisos delicados" hint={figures.sensitive.hint} />
          </SetupPanelColumns>

          {detail ? (
            <AbilitiesSection
              hint="Se arma solo con lo que elegís en «Permisos»."
              abilities={abilities}
              emptyText="Todavía no tiene permisos. Elegilos en «Permisos»."
            >
              <button type="button" className={textButton} onClick={() => setDetail(false)}>
                Ver resumen
              </button>
            </AbilitiesSection>
          ) : (
            <SetupBoxRow>
              <SetupSection
                id="que-puede-resumen"
                title="Qué puede hacer"
                actions={
                  <>
                    <button type="button" className={textButton} onClick={() => setDetail(true)}>
                      Ver detalle
                    </button>
                    {change}
                  </>
                }
              >
                <Lines lines={figures.can} empty="Todavía no puede hacer nada." />
              </SetupSection>
              <SetupSection id="que-no-puede" title="Qué no puede" actions={change}>
                <Lines lines={figures.cannot} empty="Puede hacer de todo." />
              </SetupSection>
            </SetupBoxRow>
          )}
        </>
      )}

      <SetupSection id="datos-del-conjunto" title="Nombre y descripción">
        <div className="grid gap-4 md:grid-cols-2">
          <SetupField id="ps-meta-label" label="Nombre" error={label.trim() ? undefined : 'El nombre no puede quedar vacío.'}>
            {(aria) => (
              <input
                {...aria}
                className={setupInput}
                value={label}
                onChange={(e) => props.onLabelChange(e.target.value)}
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
                onChange={(e) => props.onDescriptionChange(e.target.value)}
              />
            )}
          </SetupField>
        </div>
        <p className="border-t border-border-subtle pt-3 text-sm text-text-muted" suppressHydrationWarning>
          <span>Nombre interno</span> <span className="font-mono text-text-main">{set.key}</span>
          {modifiedBy ? ` · Modificado por ${modifiedBy}` : ''}
          {set.updatedAt ? ` · ${formatAuditDate(set.updatedAt)}` : ''}
        </p>
      </SetupSection>
    </div>
  );
}
