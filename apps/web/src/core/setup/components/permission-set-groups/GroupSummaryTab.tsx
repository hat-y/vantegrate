'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Lock, Trash2 } from 'lucide-react';
import { listPermissionSetGroupAssignments } from '../../permissions/client';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import type { PermissionSetGroupDto } from '../../permissions/types';
import type { SummaryLine } from '../../users/summary';
import {
  SetupBoxRow,
  SetupField,
  SetupPanelColumns,
  SetupPanelStat,
  SetupRow,
  SetupRows,
  SetupSection,
  setupBtn,
  setupInput,
} from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { AbilitiesSection } from '../abilities/AbilitiesSection';
import { DefaultAppSelect, useTenantApps } from '../DefaultAppSelect';
import type { SetFigures } from '../permission-set-detail/summaryFigures';
import type { EffectiveResult } from './effective';

const textButton =
  'inline-flex min-h-11 items-center rounded text-sm font-semibold text-primary underline decoration-panel-accent decoration-2 underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6';

function names(list: string[]): string {
  if (list.length > 3) return `${list.slice(0, 2).join(', ')} y ${list.length - 2} más`;
  return list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} y ${list.at(-1)}`;
}

function Lines({ lines, empty }: { lines: SummaryLine[]; empty: string }) {
  if (lines.length === 0) return <p className="text-sm text-text-muted">{empty}</p>;
  return (
    <SetupRows>
      {lines.map(({ allowed, title, detail }) => {
        const Icon = allowed ? Check : Lock;
        return (
          <SetupRow
            key={`${title}|${detail ?? ''}`}
            lead={<Icon aria-hidden="true" className={`size-4 ${allowed ? 'text-primary' : 'text-text-muted'}`} />}
            title={title}
            detail={detail ?? ''}
          />
        );
      })}
    </SetupRows>
  );
}

export interface GroupSummaryTabProps {
  group: PermissionSetGroupDto;
  /** Labels of the sets the draft includes. */
  setNames: string[];
  /** `null` while the sets, the exceptions or the catalogues load. */
  result: EffectiveResult | null;
  figures: SetFigures | null;
  phraseOf: (key: string) => string;
  /** Set when something the summary is worked out from could not be loaded. */
  onRetry?: () => void;
  label: string;
  description: string;
  onLabelChange: (next: string) => void;
  onDescriptionChange: (next: string) => void;
  app: string | null;
  /** Whether what the group gives opens that app; `undefined` while it is not known. */
  appOpens?: boolean;
  onAppChange: (slug: string | null) => void;
  appError: string | null;
  saving: boolean;
  onClone: () => void;
  onDelete: () => void;
}

/** «Resumen»: what the draft lets the people of the group do, and the group's own data. */
export function GroupSummaryTab(props: GroupSummaryTabProps) {
  const { group, setNames, result, figures, label, description, app } = props;
  const [detail, setDetail] = useState(false);
  const people = useQuery({
    queryKey: ['setup', 'group-people-summary', group.key],
    queryFn: () => listPermissionSetGroupAssignments(group.key),
    retry: false,
    refetchOnMount: 'always',
  });
  const holders = Array.isArray(people.data) ? people.data : null;
  const count = holders?.length ?? group.peopleAssigned;
  const apps = useTenantApps();
  const appLabel = apps.data?.find((a) => a.slug === app)?.label ?? app;
  const cut = result?.cut ?? [];
  const cutPhrases = cut.map((line) => props.phraseOf(line.key));
  const modifiedBy = group.lastModifiedBy?.trim();
  const cannot: SummaryLine[] = [
    ...cutPhrases.map((title) => ({ allowed: false, title, detail: 'Por la excepción de este grupo' })),
    ...(figures?.cannot ?? []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={props.onClone}>
          <Copy className="size-4" aria-hidden="true" />
          Clonar
        </button>
        <button type="button" className={`${setupBtn} !text-status-danger max-sm:flex-1`} onClick={props.onDelete}>
          <Trash2 className="size-4" aria-hidden="true" />
          Eliminar
        </button>
      </div>

      <SetupPanelColumns label="Resumen del grupo">
        <SetupPanelStat
          value={setNames.length}
          label={setNames.length === 1 ? 'Conjunto' : 'Conjuntos'}
          hint={names(setNames) || 'Todavía ninguno'}
        />
        <SetupPanelStat
          value={result ? cut.length : '—'}
          label={cut.length === 1 ? 'Excepción' : 'Excepciones'}
          hint={!result ? undefined : cut.length === 0 ? 'No quita nada' : `Quita: ${names(cutPhrases)}`}
        />
        <SetupPanelStat
          value={count ?? '—'}
          label={count === 1 ? 'Persona' : 'Personas'}
          hint={count === 0 ? 'Todavía nadie' : holders ? names(holders.map((p) => p.displayName || p.email)) : undefined}
        />
        {app ? <SetupPanelStat value={appLabel} label="Se abre al entrar" hint={props.appOpens === false ? 'Este grupo no la puede abrir' : 'La primera vez que entran'} /> : null}
      </SetupPanelColumns>

      {props.onRetry ? (
        <LoadFailure message="No se pudo calcular lo que puede hacer." onRetry={props.onRetry} />
      ) : !result || !figures ? (
        <p aria-busy="true" className="min-h-screen text-sm text-text-muted">
          Calculando lo que puede hacer…
        </p>
      ) : detail ? (
        <AbilitiesSection
          hint="Lo que recibe cada persona del grupo: los conjuntos incluidos menos las excepciones."
          abilities={result.abilities}
          emptyText="Todavía no pueden hacer nada: agregá un conjunto en «Conjuntos»."
        >
          {cut.length > 0 ? (
            <div className="border-t border-border-subtle pt-4">
              <h3 className="text-sm font-semibold text-text-main">Quitado por excepciones</h3>
              <ul className="mt-2 space-y-2">
                {cut.map((line) => (
                  <li key={line.key} className="flex items-start gap-2 text-sm text-text-main">
                    <Lock className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
                    <span>
                      {line.text} <span className="text-text-muted">por la excepción «{line.by}»</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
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
              <button type="button" className={textButton} onClick={() => setDetail(true)}>
                Ver detalle
              </button>
            }
          >
            <Lines lines={figures.can} empty="Todavía no pueden hacer nada: agregá un conjunto en «Conjuntos»." />
          </SetupSection>
          <SetupSection id="que-no-puede" title="Qué no puede">
            <Lines lines={cannot} empty="Nada para destacar." />
          </SetupSection>
        </SetupBoxRow>
      )}

      <SetupSection id="datos-del-grupo" title="Datos del grupo">
        <div className="grid items-start gap-4 md:grid-cols-2">
          <SetupField id="psg-meta-label" label="Nombre" error={label.trim() ? undefined : 'El nombre no puede quedar vacío.'}>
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
          <SetupField id="psg-meta-description" label="Descripción">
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
          <div className="max-w-[52ch] text-sm">
            <DefaultAppSelect
              id="psg-default-app"
              value={app}
              onChange={props.onAppChange}
              disabled={props.saving}
              error={props.appError}
            />
          </div>
        </div>
        <p className="border-t border-border-subtle pt-3 text-sm text-text-muted" suppressHydrationWarning>
          <span>Nombre interno</span> <span className="font-mono text-text-main">{group.key}</span>
          {modifiedBy ? ` · Modificado por ${modifiedBy}` : ''}
          {group.updatedAt ? ` · ${formatAuditDate(group.updatedAt)}` : ''}
        </p>
      </SetupSection>
    </div>
  );
}
