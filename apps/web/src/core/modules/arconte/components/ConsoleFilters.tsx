'use client';

/**
 * The filters of the Arconte mode of the console: Canal, Estado del documento and Proveedor. They
 * go to the server list (`channel`, `estado`, `proveedor` with `scope=arconte`), so they apply to
 * every conversation of the scope, not just the loaded ones.
 */

import { useState } from 'react';
import { Filter } from 'lucide-react';
import {
  CHANNEL_FILTERS,
  STATUS_FILTERS,
  activeFilterCount,
  statusLabel,
  type ArconteFilters,
} from '../lib/console';
import { FOCUS } from './ui';

const FIELD = 'h-11 sm:h-9 w-full rounded-lg border border-border-subtle bg-surface px-2 text-sm';

export default function ConsoleFilters({
  filters,
  onChange,
}: {
  filters: ArconteFilters;
  onChange: (next: ArconteFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = activeFilterCount(filters);
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="arconte-console-filters"
        onClick={() => setOpen((on) => !on)}
        className={`inline-flex h-11 sm:h-9 items-center gap-1.5 rounded-lg border border-border-subtle px-2.5 text-xs font-medium text-text-main ${FOCUS}`}
      >
        <Filter className="size-3.5" aria-hidden /> Filtros de Arconte
        {count > 0 ? (
          <span className="rounded bg-primary px-1.5 text-xs text-white" aria-label={`${count} activos`}>
            {count}
          </span>
        ) : null}
      </button>
      {open ? (
        <div id="arconte-console-filters" className="mt-2 grid grid-cols-1 gap-2">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Canal
            <select
              className={`${FIELD} ${FOCUS}`}
              value={filters.canal}
              onChange={(e) => onChange({ ...filters, canal: e.target.value })}
            >
              <option value="">Todos</option>
              {CHANNEL_FILTERS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Estado del documento
            <select
              className={`${FIELD} ${FOCUS}`}
              value={filters.estado}
              onChange={(e) => onChange({ ...filters, estado: e.target.value })}
            >
              <option value="">Todos</option>
              {STATUS_FILTERS.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Proveedor
            <input
              className={`${FIELD} ${FOCUS}`}
              value={filters.proveedor}
              onChange={(e) => onChange({ ...filters, proveedor: e.target.value })}
              placeholder="Nombre del proveedor"
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}
