'use client';

import React from 'react';
import type { VantiosModelCatalogDto, VantiosModelDto } from '@vantegrate/api-types';
import { btn, inputClass } from './ui';

export type CatalogState =
  | { status: 'pending' }
  | { status: 'error'; retry: () => void }
  | { status: 'ready'; catalog: VantiosModelCatalogDto };

/** The text of a model in a dropdown: its name and the two prices, from the server's own display strings. */
export const modelOption = (m: VantiosModelDto) =>
  `${m.name} · ${m.inputPriceDisplay} / ${m.outputPriceDisplay.replace('US$ ', '')} por millón`;

/**
 * The dropdown of the models that can be chosen. A saved model that left the catalogue stays
 * selected and is announced. When the catalogue cannot be loaded the id is a plain text box: the
 * server still checks it.
 */
export function ModelPicker({
  id,
  value,
  onChange,
  aria,
  state,
}: {
  id: string;
  value: string;
  onChange: (id: string) => void;
  aria: { 'aria-describedby': string | undefined; 'aria-invalid': boolean };
  state: CatalogState;
}) {
  if (state.status === 'pending') {
    return <p className="min-h-11 text-sm text-text-muted sm:min-h-9">Cargando los modelos…</p>;
  }
  if (state.status === 'error') {
    return (
      <div className="space-y-2">
        <input
          id={id}
          type="text"
          maxLength={200}
          className={inputClass}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...aria}
        />
        <p role="alert" className="text-sm text-status-danger">
          No se pudo cargar el catálogo de modelos. Podés escribir el id del modelo; se valida al guardar.
        </p>
        <button type="button" className={btn} onClick={state.retry}>
          Reintentar el catálogo
        </button>
      </div>
    );
  }

  const { models } = state.catalog;
  const missing = !models.some((m) => m.id === value);
  return (
    <div className="space-y-2">
      <select id={id} className={inputClass} value={value} onChange={(e) => onChange(e.target.value)} {...aria}>
        {missing ? <option value={value}>Modelo guardado (no disponible)</option> : null}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {modelOption(m)}
          </option>
        ))}
      </select>
      {missing ? (
        <p role="status" className="text-sm text-status-warning">
          El modelo guardado ya no está disponible. Elegí otro.
        </p>
      ) : null}
    </div>
  );
}
