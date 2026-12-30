'use client';

import React, { useMemo } from 'react';
import { diffRules, type RuleChange, type Segment } from './instructionsDiff';

const HEADING: Record<RuleChange['kind'], string> = {
  edited: 'Regla cambiada',
  added: 'Regla agregada',
  removed: 'Regla borrada',
};

/** Struck through or underlined, and said: never told apart by colour alone. */
function Marked({ segments }: { segments: Segment[] }) {
  return (
    <p className="text-sm text-text-main [overflow-wrap:anywhere]">
      {segments.map((s, index) =>
        s.mark === 'removed' ? (
          <del key={index} className="bg-status-danger-soft text-status-danger line-through">
            <span className="sr-only">se borra: </span>
            {s.text}
          </del>
        ) : s.mark === 'added' ? (
          <ins key={index} className="bg-status-success-soft font-semibold text-status-success underline">
            <span className="sr-only">se agrega: </span>
            {s.text}
          </ins>
        ) : (
          <React.Fragment key={index}>{s.text}</React.Fragment>
        ),
      )}
    </p>
  );
}

function Side({ label, segments }: { label: string; segments: Segment[] }) {
  return (
    <div className="space-y-1 rounded-lg border border-border-subtle p-3">
      <p className="text-xs font-semibold text-text-muted">{label}</p>
      <Marked segments={segments} />
    </div>
  );
}

/** What a version changes of today's rules, with today's and its own text of each one. */
export function RulesChanges({ current, tried }: { current: string; tried: string }) {
  const { changes, reordered } = useMemo(() => diffRules(current, tried), [current, tried]);
  if (changes.length === 0 && !reordered) {
    return <p className="text-sm text-text-main">Sin cambios respecto de las de hoy.</p>;
  }
  return (
    <div className="space-y-4">
      {reordered ? <p className="text-sm text-text-main">Cambió el orden de las reglas.</p> : null}
      {changes.map((change, index) => (
        <div key={index} className="space-y-2">
          <h3 className="text-sm font-semibold text-text-main">
            {change.datum ? `${HEADING[change.kind]}: «${change.datum}»` : HEADING[change.kind]}
          </h3>
          {change.before ? <Side label="Hoy" segments={change.before} /> : null}
          {change.after ? <Side label="En esta versión" segments={change.after} /> : null}
        </div>
      ))}
    </div>
  );
}
