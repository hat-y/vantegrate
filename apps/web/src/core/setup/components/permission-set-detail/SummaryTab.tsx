'use client';

import React from 'react';
import { Check, Lock } from 'lucide-react';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import type { PermissionSetDto } from '../../permissions/types';
import { SetupField, SetupSection, setupInput } from '../ui';
import type { EditorTab } from '../../permissions/detailPane';
import { sensitiveSentences } from './presentation/sensitiveSummary';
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
            {line.parts.map((p) => p.text).join(', ')}.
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
  /** Goes to another tab of the set (the link of the sensitive note). */
  onOpenTab?: (tab: EditorTab) => void;
}

/** «Resumen»: what the draft lets the set do (generated, never typed) and the set's own data. */
export function SummaryTab({ set, summary, label, description, onLabelChange, onDescriptionChange, onOpenTab }: SummaryTabProps) {
  const sensitive = sensitiveSentences(summary);
  const modifiedBy = set.lastModifiedBy?.trim();
  const labelError = label.trim() ? undefined : 'El nombre no puede quedar vacío.';
  return (
    <div className="space-y-4">
      <SetupSection
        id="que-puede-hacer"
        title="Qué puede hacer"
        hint="Se genera solo a partir de «Datos» y «Apps y acciones»: no se escribe a mano."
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
        {sensitive.sentences.length > 0 ? (
          <div role="note" className="border-t border-border-subtle pt-3 text-sm text-text-muted">
            <p className="max-w-[65ch]">{sensitive.sentences.join(' ')}</p>
            {onOpenTab && sensitive.target ? (
              <button
                type="button"
                onClick={() => onOpenTab(sensitive.target === 'datos' ? 'datos' : 'apps')}
                className="mt-1 inline-flex min-h-9 items-center font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              >
                {sensitive.target === 'datos' ? 'Ver en Datos' : 'Ver en Apps y acciones'}
              </button>
            ) : null}
          </div>
        ) : null}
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
        <p className="border-t border-border-subtle pt-3 text-sm text-text-muted" suppressHydrationWarning>
          <span>Nombre de API</span> <span className="font-mono text-text-main">{set.key}</span>
          {modifiedBy ? ` · Modificado por ${modifiedBy}` : ''}
          {set.updatedAt ? ` · ${formatAuditDate(set.updatedAt)}` : ''}
        </p>
      </SetupSection>
    </div>
  );
}
