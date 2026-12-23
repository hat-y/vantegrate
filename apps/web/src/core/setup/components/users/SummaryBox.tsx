'use client';

import React from 'react';
import { Check, Lock } from 'lucide-react';
import type { SummaryLine } from '../../users/summary';
import { SetupSection } from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { setupTextBtn } from './styles';

/** «Qué puede hacer» in a few lines; «Ver detalle» opens the full grid. */
export function SummaryBox({
  lines,
  onRetry,
  onDetail,
}: {
  /** `null` while it is being worked out; empty when the person can do nothing. */
  lines: SummaryLine[] | null;
  /** Set when what the lines are worked out from could not be loaded. */
  onRetry?: () => void;
  onDetail: () => void;
}) {
  return (
    <SetupSection
      id="que-puede-hacer"
      title="Qué puede hacer"
      actions={
        lines && lines.length > 0 && !onRetry ? (
          <button type="button" className={setupTextBtn} onClick={onDetail}>
            Ver detalle
          </button>
        ) : null
      }
    >
      {onRetry ? (
        <LoadFailure message="No se pudo calcular lo que puede hacer." onRetry={onRetry} />
      ) : !lines ? (
        <div aria-busy="true" className="min-h-40">
          <span className="sr-only">Calculando lo que puede hacer…</span>
        </div>
      ) : lines.length === 0 ? (
        <p className="text-sm text-text-muted">Todavía no puede hacer nada en la plataforma.</p>
      ) : (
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
      )}
    </SetupSection>
  );
}
