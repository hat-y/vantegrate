'use client';

/** One row, corrected there: only what the person changed is sent. */

import { useState } from 'react';
import type { ImportDto, ImportRowDto, ImportRowRequest } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { userMessage } from '@/core/lib/errors/userError';
import { BUTTON, INPUT, PRIMARY } from './parts';
import { targetLabel } from './words';

export default function RowCorrection({
  load,
  row,
  onSave,
  onClose,
}: {
  load: ImportDto;
  row: ImportRowDto;
  onSave: (change: ImportRowRequest) => Promise<void>;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mapped = new Set([
    ...load.columns.flatMap((c) => (c.field ? [c.field] : [])),
    ...[...row.problems, ...(row.warnings ?? [])].flatMap((p) => (p.field ? [p.field] : [])),
  ]);
  const fields = load.targets.filter((t) => mapped.has(t.key));

  const submit = async (change: ImportRowRequest) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(change);
    } catch (failed) {
      setError(userMessage(failed, 'No se pudo guardar la corrección. Probá de nuevo.'));
      setBusy(false);
    }
  };

  const changed = Object.fromEntries(
    Object.entries(values)
      .filter(([key, value]) => value !== (row.values[key] ?? ''))
      .map(([key, value]) => [key, value === '' ? null : value]),
  );

  return (
    <Modal
      open
      onClose={onClose}
      mobileSheet
      title={`Corregir la fila ${row.row}`}
      description="Se corrige solo acá: tu archivo no cambia. Todavía no se guardó nada."
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (Object.keys(changed).length === 0) onClose();
          else void submit({ values: changed });
        }}
      >
        {fields.map((target) => {
          const problem = row.problems.find((p) => p.field === target.key);
          const doubt = problem ? undefined : row.warnings?.find((w) => w.field === target.key);
          const hint = problem?.message ?? doubt?.message ?? (target.options.length > 0 ? `Opciones: ${target.options.join(', ')}.` : null);
          const id = `correct-${target.key}`;
          return (
            <div key={target.key} className="space-y-1">
              <label htmlFor={id} className="block text-sm font-semibold text-text-main">
                {targetLabel(target)}
              </label>
              <input
                id={id}
                className={INPUT}
                value={values[target.key] ?? row.values[target.key] ?? ''}
                aria-invalid={problem ? true : undefined}
                aria-describedby={hint ? `${id}-hint` : undefined}
                onChange={(event) => setValues((v) => ({ ...v, [target.key]: event.target.value }))}
              />
              {hint ? (
                <p id={`${id}-hint`} className={`text-xs ${problem ? 'text-status-danger' : doubt ? 'text-status-warning' : 'text-text-muted'}`}>
                  {hint}
                </p>
              ) : null}
            </div>
          );
        })}
        {error ? (
          <p role="alert" className="text-sm text-status-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-between gap-2 pt-1">
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void submit({ leftOut: true })}>
            Dejar la fila afuera
          </button>
          <button type="submit" className={PRIMARY} disabled={busy}>
            {busy ? 'Guardando…' : 'Guardar la corrección'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
