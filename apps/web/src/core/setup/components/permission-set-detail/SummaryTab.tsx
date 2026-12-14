'use client';

import React from 'react';
import { Check, Lock, TriangleAlert } from 'lucide-react';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import type { PermissionSetDto } from '../../permissions/types';
import { SetupField, SetupSection, setupInput } from '../ui';
import { SensiblePill } from './ActionSwitchRow';
import type { Summary, SummaryLine } from './model';

function Line({ line, negative }: { line: SummaryLine; negative?: boolean }) {
  const Icon = negative ? Lock : Check;
  return (
    <li className="flex items-start gap-2 text-sm text-text-main">
      <Icon className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
      <span>
        {negative && line.parts.length === 0 ? (
          line.text
        ) : (
          <>
            <b>{line.title}</b>
            {' · '}
            {negative ? 'no puede ' : ''}
            {line.parts.map((p, i) => (
              <React.Fragment key={`${p.text}-${i}`}>
                {i > 0 ? ', ' : ''}
                {p.text}
                {p.sensitive ? (
                  <>
                    {' '}
                    <SensiblePill />
                  </>
                ) : null}
              </React.Fragment>
            ))}
            .
          </>
        )}
      </span>
    </li>
  );
}

export interface SummaryTabProps {
  set: PermissionSetDto;
  summary: Summary;
  label: string;
  description: string;
  onLabelChange: (next: string) => void;
  onDescriptionChange: (next: string) => void;
}

/** «Resumen»: what the draft lets the set do (generated, never typed) and the set's own data. */
export function SummaryTab({ set, summary, label, description, onLabelChange, onDescriptionChange }: SummaryTabProps) {
  const labelError = label.trim() ? undefined : 'El nombre no puede quedar vacío.';
  return (
    <div className="space-y-4">
      <SetupSection
        id="que-puede-hacer"
        title="Qué puede hacer"
        hint="Se genera solo a partir de «Datos» y «Apps y acciones»: no se escribe a mano."
        actions={
          summary.sensitive.length > 0 ? (
            <span className="inline-flex items-start gap-1.5 rounded-lg border border-status-warning bg-status-warning/15 px-2.5 py-1 text-sm font-semibold text-text-main">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              Incluye permisos sensibles: {summary.sensitive.join(', ')}
            </span>
          ) : (
            <span className="inline-flex rounded-lg border border-border-subtle bg-surface-alt px-2.5 py-1 text-sm font-semibold text-text-main">
              Sin permisos sensibles
            </span>
          )
        }
      >
        <div className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-base font-semibold text-text-main">Puede</h3>
            <ul className="space-y-2">
              {summary.can.length > 0 ? (
                summary.can.map((line) => <Line key={line.title} line={line} />)
              ) : (
                <li className="text-sm text-text-muted">Todavía no tiene permisos.</li>
              )}
            </ul>
          </div>
          <div className="space-y-2">
            <h3 className="text-base font-semibold text-text-main">No puede</h3>
            <ul className="space-y-2">
              {summary.cannot.length > 0 ? (
                summary.cannot.map((line) => <Line key={line.title} line={line} negative />)
              ) : (
                <li className="text-sm text-text-muted">Puede todo lo del catálogo.</li>
              )}
            </ul>
          </div>
        </div>
      </SetupSection>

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
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-text-muted">Nombre de API</dt>
            <dd className="font-mono text-text-main">{set.key}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Creado</dt>
            <dd className="text-text-main" suppressHydrationWarning>
              {[set.createdBy?.trim(), set.createdAt ? formatAuditDate(set.createdAt) : '']
                .filter(Boolean)
                .join(' · ') || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">Última modificación</dt>
            <dd className="text-text-main" suppressHydrationWarning>
              {[set.lastModifiedBy?.trim(), set.updatedAt ? formatAuditDate(set.updatedAt) : '']
                .filter(Boolean)
                .join(' · ') || '—'}
            </dd>
          </div>
        </dl>
      </SetupSection>
    </div>
  );
}
