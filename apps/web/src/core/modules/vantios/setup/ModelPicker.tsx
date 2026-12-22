'use client';

import React, { useMemo, useState } from 'react';
import type { VantiosModelCatalogDto, VantiosModelDto } from '@vantegrate/api-types';
import { btn, inputClass } from './ui';

/** The models shown at once: the catalogue has hundreds, the search narrows it down. */
export const MAX_SHOWN = 40;

export type CatalogState =
  | { status: 'pending' }
  | { status: 'error'; retry: () => void }
  | { status: 'ready'; catalog: VantiosModelCatalogDto };

/** `US$ 0,10 / US$ 0,50 por 1M`, from the server's own display strings (integer micro-USD). */
export const priceLine = (m: VantiosModelDto) =>
  `Entrada ${m.inputPriceDisplay} · Salida ${m.outputPriceDisplay} por 1M de tokens`;

/** Every word typed must be in the name or the id (any case). */
export function filterModels(models: VantiosModelDto[], query: string): VantiosModelDto[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return models;
  return models.filter((m) => {
    const haystack = `${m.name} ${m.id}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

/**
 * Searchable list of the models OpenRouter offers for tools, with name, id and price per 1M tokens
 * (S14). `id` goes on the search box so the field's label and errors point at it. When the
 * catalogue cannot be loaded the id is a plain text box: the server still checks it.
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
  const [query, setQuery] = useState('');
  const models = state.status === 'ready' ? state.catalog.models : [];
  const matches = useMemo(() => filterModels(models, query), [models, query]);

  if (state.status === 'pending') {
    return <p className="text-xs text-text-muted">Cargando el catálogo de modelos…</p>;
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
        <p role="alert" className="text-xs text-status-danger">
          No se pudo cargar el catálogo de modelos. Podés escribir el id del modelo; se valida al guardar.
        </p>
        <button type="button" className={btn} onClick={state.retry}>
          Reintentar el catálogo
        </button>
      </div>
    );
  }

  const chosen = models.find((m) => m.id === value);
  const shown = matches.slice(0, MAX_SHOWN);
  return (
    <div className="space-y-2">
      <input
        id={id}
        type="search"
        autoComplete="off"
        placeholder="Buscar por nombre o id"
        className={inputClass}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        {...aria}
      />
      <p className="text-xs text-text-main" data-testid={`${id}-chosen`}>
        <span className="text-text-muted">Elegido: </span>
        {chosen ? (
          <>
            <b>{chosen.name}</b> · <code className="font-mono">{chosen.id}</code>
            <span className="block text-text-muted">{priceLine(chosen)}</span>
          </>
        ) : (
          <>
            <code className="font-mono">{value}</code>
            <span className="block text-status-warning">Este modelo no está en el catálogo actual.</span>
          </>
        )}
      </p>
      {shown.length === 0 ? (
        <p className="text-xs text-text-muted">Ningún modelo coincide con la búsqueda.</p>
      ) : (
        <ul
          aria-label="Modelos disponibles"
          className="max-h-56 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle"
        >
          {shown.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                aria-pressed={m.id === value}
                onClick={() => onChange(m.id)}
                className={`block w-full px-3 py-2 text-left text-xs hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
                  m.id === value ? 'bg-surface-alt' : ''
                }`}
              >
                <b className="text-text-main">{m.name}</b>
                <code className="block font-mono text-text-muted">{m.id}</code>
                <span className="block text-text-muted">{priceLine(m)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {matches.length > shown.length ? (
        <p className="text-xs text-text-muted">
          Mostrando {shown.length} de {matches.length} modelos. Escribí para acotar la búsqueda.
        </p>
      ) : null}
    </div>
  );
}
