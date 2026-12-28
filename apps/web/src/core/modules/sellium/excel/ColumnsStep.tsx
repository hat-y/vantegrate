'use client';

/** Which column of the file is which field. Every change is kept in the load, on the server. */

import { useState } from 'react';
import type { ImportDto, ImportSetupRequest } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { imports, isInProgress, isTryAgain } from './client';
import { BUTTON, CARD, Heading, INPUT, Notice, PRIMARY } from './parts';
import { agree, count, counted, targetLabel, WORDS, type ImportObject } from './words';

export default function ColumnsStep({
  load,
  object,
  onChange,
  onBack,
  onReview,
  onInProgress,
}: {
  onInProgress: () => void;
  load: ImportDto;
  object: ImportObject;
  onChange: (load: ImportDto) => void;
  onBack: () => void;
  onReview: () => void;
}) {
  const words = WORDS[object];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The change that was refused only because something else was being saved. */
  const [again, setAgain] = useState<ImportSetupRequest | null>(null);
  const [headerRow, setHeaderRow] = useState(String(load.headerRow));
  const sheet = load.sheets[load.sheet];
  const used = load.columns.filter((c) => c.field);
  // Records that exist are found by these; a new one needs the required ones.
  const missing = load.targets.filter((t) => t.required && !used.some((c) => c.field === t.key));

  const change = async (request: ImportSetupRequest) => {
    setSaving(true);
    setError(null);
    setAgain(null);
    try {
      const next = await imports.setUp(load.id, request);
      setHeaderRow(String(next.headerRow));
      onChange(next);
    } catch (failure) {
      if (isInProgress(failure)) {
        onInProgress();
        return;
      }
      if (isTryAgain(failure)) setAgain(request);
      setHeaderRow(String(load.headerRow));
      setError(userMessage(failure, 'No se pudo guardar el cambio. Probá de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  /** A field moves to the new column: it is never in two. */
  const map = (index: number, field: string | null) => {
    const mapping: Record<string, string | null> = {};
    for (const column of load.columns) {
      mapping[String(column.index)] =
        column.index === index ? field : field && column.field === field ? null : (column.field ?? null);
    }
    void change({ mapping });
  };

  const applyHeader = () => {
    const row = Number(headerRow);
    if (Number.isInteger(row) && row > 0 && row !== load.headerRow) void change({ headerRow: row });
    else setHeaderRow(String(load.headerRow));
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading>Decinos qué es cada columna</Heading>
        <p className="max-w-[65ch] text-sm text-text-muted">
          {`Leímos «${load.fileName}»: ${counted(sheet?.rows ?? 0, 'fila', 'filas')}. ${used.length === 1 ? 'Reconocimos 1 columna' : `Reconocimos ${used.length} columnas`}; corregí lo que haga falta.`}
        </p>
      </div>
      {error ? (
        <Notice title={error}>
          {again ? (
            <button type="button" className={PRIMARY} onClick={() => void change(again)}>
              Probar de nuevo
            </button>
          ) : null}
        </Notice>
      ) : null}
      {sheet?.tooLarge ? (
        <Notice
          title={`La hoja «${sheet.name}» tiene más de 10.000 filas o más de 100 columnas`}
          detail="Partila en varios archivos y subilos de a uno. No se guardó nada."
        />
      ) : null}
      {missing.length > 0 ? (
        <Notice
          title={`No encontramos cuál es «${targetLabel(missing[0])}»`}
          detail={`Elegí la columna de tu archivo que lo tiene. Sin eso no se pueden crear ${words.many} ${agree(words, 'nuevos', 'nuevas')}.`}
        />
      ) : null}

      <div className="flex flex-wrap gap-3">
        {load.sheets.length > 1 ? (
          <label className="min-w-48 space-y-1 text-sm font-semibold text-text-main">
            Hoja del archivo
            <select
              className={INPUT}
              value={load.sheet}
              disabled={saving}
              onChange={(event) => void change({ sheet: Number(event.target.value) })}
            >
              {load.sheets.map((s, i) => (
                <option key={s.name} value={i}>{`${s.name} (${count(s.rows)} filas)`}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="w-48 space-y-1 text-sm font-semibold text-text-main">
          Fila de los títulos
          <input
            className={INPUT}
            inputMode="numeric"
            value={headerRow}
            disabled={saving}
            onChange={(event) => setHeaderRow(event.target.value)}
            onBlur={applyHeader}
            onKeyDown={(event) => {
              if (event.key === 'Enter') applyHeader();
            }}
          />
        </label>
      </div>

      <div className={`${CARD} !p-0`}>
        <div className="hidden grid-cols-3 gap-3 border-b border-border-subtle px-4 py-2 text-xs font-semibold text-text-muted sm:grid">
          <span>En tu archivo</span>
          <span>Ejemplo</span>
          <span>En Sellium</span>
        </div>
        <ul>
          {load.columns.map((column) => (
            <li key={column.index} className="grid gap-1 border-b border-border-subtle px-4 py-3 last:border-0 sm:grid-cols-3 sm:items-center sm:gap-3">
              <span className="break-words text-sm font-semibold text-text-main">{column.header}</span>
              <span className="truncate text-sm text-text-muted">{column.samples.join(' · ') || 'Vacía'}</span>
              <select
                aria-label={`En Sellium, «${column.header}»`}
                className={INPUT}
                value={column.field ?? ''}
                disabled={saving}
                onChange={(event) => map(column.index, event.target.value || null)}
              >
                <option value="">No traer esta columna</option>
                {load.targets.map((target) => (
                  <option key={target.key} value={target.key}>
                    {targetLabel(target)}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
      </div>

      <fieldset className={`${CARD} space-y-2`} disabled={saving}>
        <legend className="sr-only">{`Con ${agree(words, 'los', 'las')} ${words.many} que ya existen`}</legend>
        <p className="text-sm font-semibold text-text-main" aria-hidden="true">
          {
            {
              Product: 'Si un código ya existe en Sellium',
              Customer: 'Si un cliente ya existe en Sellium (por identificación o correo)',
              Category: 'Si una categoría ya existe en Sellium (por su nombre)',
            }[object]
          }
        </p>
        {[
          ['update', `Actualizar ${agree(words, 'ese', 'esa')} ${words.one} con los datos del archivo (una celda vacía no borra nada)`],
          ['skip', agree(words, 'Dejarlo como está y traer solo los nuevos', 'Dejarla como está y traer solo las nuevas')],
        ].map(([value, text]) => (
          <label key={value} className="flex min-h-11 items-center gap-2 text-sm text-text-main sm:min-h-9">
            <input
              type="radio"
              name="onExisting"
              className="size-4 accent-primary"
              checked={load.onExisting === value}
              onChange={() => void change({ onExisting: value })}
            />
            {text}
          </label>
        ))}
      </fieldset>

      {load.matchByNameApplies ? (
        <div className={`${CARD} space-y-1`}>
          <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-text-main sm:min-h-9">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              aria-describedby="match-by-name-description"
              checked={load.matchByName ?? false}
              disabled={saving}
              onChange={(event) => void change({ matchByName: event.target.checked })}
            />
            Buscar por nombre los productos sin código
          </label>
          <p id="match-by-name-description" className="max-w-[65ch] text-sm text-text-muted">
            Si en Sellium ya hay un producto con el mismo nombre, se usa ese en vez de crear otro. Las mayúsculas y los
            acentos no cuentan. Los que tienen código se siguen buscando por código.
          </p>
        </div>
      ) : null}

      <p className="text-sm text-text-muted">Todavía no se guardó nada.</p>
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={BUTTON} onClick={onBack}>
          Elegir otro archivo
        </button>
        <button type="button" className={PRIMARY} disabled={saving || sheet?.tooLarge || used.length === 0} onClick={onReview}>
          {`Revisar ${counted(sheet?.rows ?? 0, 'fila', 'filas')}`}
        </button>
      </div>
    </div>
  );
}
