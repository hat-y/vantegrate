'use client';

import React from 'react';
import { Check, Lock, TriangleAlert } from 'lucide-react';
import { SetupSection } from '../ui';
import { SensiblePill } from '../permission-set-detail/ActionSwitchRow';
import type { EffectiveResult } from './effective';

/** «Qué pueden hacer»: generated from the draft (included sets minus exceptions), never typed. */
export function ResultSection({ result, loading }: { result: EffectiveResult | null; loading: boolean }) {
  const sensitive = result?.summary.sensitive ?? [];
  return (
    <SetupSection
      id="que-pueden-hacer"
      title="Qué pueden hacer"
      hint="Lo que tiene cada persona del grupo: los conjuntos incluidos menos las excepciones."
      actions={
        result && sensitive.length > 0 ? (
          <span className="inline-flex items-start gap-1.5 rounded-lg border border-status-warning bg-status-warning/15 px-2.5 py-1 text-sm font-semibold text-text-main">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Incluye permisos sensibles: {sensitive.join(', ')}
          </span>
        ) : null
      }
    >
      {!result || loading ? (
        <p className="text-sm text-text-muted">Calculando lo que pueden hacer…</p>
      ) : result.summary.can.length === 0 && result.cut.length === 0 ? (
        <p className="text-sm text-text-muted">Todavía no pueden hacer nada: agregá un conjunto.</p>
      ) : (
        <ul className="space-y-2">
          {result.summary.can.map((line) => (
            <li key={line.title} className="flex items-start gap-2 text-sm text-text-main">
              <Check className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
              <span>
                <b>{line.title}</b>
                {' · '}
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
              </span>
            </li>
          ))}
          {result.cut.map((line) => (
            <li key={line.key} className="flex items-start gap-2 text-sm text-text-main">
              <Lock className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
              <span>
                {line.text}{' '}
                <span className="block text-text-muted">por la excepción «{line.by}»</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </SetupSection>
  );
}
