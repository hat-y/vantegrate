'use client';

import { MODEL_CATALOG, DEFAULT_MODEL_ID } from '@/core/lib/arconte/catalog';
import type { ModelEntry } from '@/core/lib/arconte/catalog';

export type SelectMode = 'single' | 'compare';
export const MIN_COMPARE = 2;
export const MAX_COMPARE = 4;

export interface ModelMultiSelectProps {
  mode: SelectMode;
  selected: string[];
  customId: string;
  onChangeMode: (m: SelectMode) => void;
  onChangeSelected: (ids: string[]) => void;
  onChangeCustomId: (id: string) => void;
}

function groupLabel(group: ModelEntry['group']): string {
  return group === 'china' ? 'Recomendados · calidad/precio' : 'Referencia';
}

function VisionBadge({ entry }: { entry?: ModelEntry }) {
  if (!entry || entry.visionNative) return null;
  return <span className="ml-1.5 inline-block rounded-full bg-status-warning/10 px-1.5 py-0.5 text-[0.65rem] font-semibold text-status-warning">Solo PDF</span>;
}

function renderCatalogGroup(
  entries: ModelEntry[],
  selected: string[],
  toggleFn: (id: string, checked: boolean) => void,
) {
  return entries.map((m) => {
    const checked = selected.includes(m.id);
    const atMin = checked && selected.length <= MIN_COMPARE;
    const atMax = !checked && selected.length >= MAX_COMPARE;
    return (
      <label key={m.id} className="flex items-center gap-1.5 py-0.5 text-sm cursor-pointer">
        <input type="checkbox" checked={checked} disabled={atMin || atMax} onChange={(e) => toggleFn(m.id, e.target.checked)} />
        <span>{m.label}</span>
        <VisionBadge entry={m} />
      </label>
    );
  });
}

export function ModelMultiSelect({
  mode,
  selected,
  customId,
  onChangeMode,
  onChangeSelected,
  onChangeCustomId,
}: ModelMultiSelectProps) {
  const china = MODEL_CATALOG.filter((m) => m.group === 'china');
  const western = MODEL_CATALOG.filter((m) => m.group === 'western');

  function removeCompare(id: string) {
    if (selected.length <= MIN_COMPARE) return;
    onChangeSelected(selected.filter((s) => s !== id));
  }

  function toggleCompare(id: string, checked: boolean) {
    if (checked) {
      if (selected.includes(id) || selected.length >= MAX_COMPARE) return;
      onChangeSelected([...selected, id]);
    } else {
      removeCompare(id);
    }
  }

  function addCustom() {
    const id = customId.trim();
    if (!id) return;
    if (mode === 'single') {
      onChangeSelected([id]);
    } else if (!selected.includes(id) && selected.length < MAX_COMPARE) {
      onChangeSelected([...selected, id]);
    }
    onChangeCustomId('');
  }

  const btnBase = 'flex-1 rounded-full border-none py-2 px-3 cursor-pointer font-bold font-display text-sm transition-colors';
  const btnActive = 'bg-deep-navy text-white shadow-[0_6px_16px_rgba(6,10,42,0.18)]';
  const btnInactive = 'bg-transparent text-text-muted';

  return (
    <div data-testid="arconte-model-select" className="flex flex-col gap-2.5">
      <div className="flex gap-1 rounded-full border border-border-subtle bg-surface-alt p-1" role="group" aria-label="Modo">
        <button type="button" className={`${btnBase} ${mode === 'single' ? btnActive : btnInactive}`} onClick={() => onChangeMode('single')}>Individual</button>
        <button type="button" className={`${btnBase} ${mode === 'compare' ? btnActive : btnInactive}`} onClick={() => onChangeMode('compare')}>Comparar</button>
      </div>

      {mode === 'single' ? (
        <select
          className="w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          value={selected[0] ?? ''}
          onChange={(e) => onChangeSelected([e.target.value])}
        >
          <optgroup label={groupLabel('china')}>{china.map((m) => <option key={m.id} value={m.id}>{m.label}{!m.visionNative ? ' (solo PDF)' : ''}</option>)}</optgroup>
          <optgroup label={groupLabel('western')}>{western.map((m) => <option key={m.id} value={m.id}>{m.label}{!m.visionNative ? ' (solo PDF)' : ''}</option>)}</optgroup>
        </select>
      ) : (
        <>
          <p className="m-0 text-xs text-text-muted">{selected.length}/{MAX_COMPARE} seleccionados (mín. {MIN_COMPARE})</p>
          <fieldset className="m-0 rounded-xl border border-border-subtle bg-surface-alt px-3 py-2">
            <legend className="px-1 text-xs font-bold text-text-muted">{groupLabel('china')}</legend>
            {renderCatalogGroup(china, selected, toggleCompare)}
          </fieldset>
          <fieldset className="m-0 rounded-xl border border-border-subtle bg-surface-alt px-3 py-2">
            <legend className="px-1 text-xs font-bold text-text-muted">{groupLabel('western')}</legend>
            {renderCatalogGroup(western, selected, toggleCompare)}
          </fieldset>
          {selected.length > 0 && (
            <ul className="m-0 flex flex-wrap gap-1 p-0 list-none">
              {selected.map((id) => (
                <li key={id} className="flex items-center gap-1 rounded-full border border-border-subtle bg-surface-alt px-2.5 py-1 text-xs">
                  <span className="truncate max-w-[200px]">{id}</span>
                  <button type="button" className="border-none bg-none text-text-muted cursor-pointer text-sm leading-none px-0.5 hover:text-status-danger" aria-label={`Quitar ${id}`} onClick={() => removeCompare(id)} disabled={selected.length <= MIN_COMPARE}>×</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className="flex gap-1.5">
        <input type="text" placeholder="ID de motor personalizado" value={customId} onChange={(e) => onChangeCustomId(e.target.value)} className="flex-1 rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main placeholder:text-text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary" />
        <button type="button" className="rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-sm font-semibold text-text-muted hover:border-primary hover:text-primary-strong transition-colors cursor-pointer" onClick={addCustom}>{mode === 'single' ? 'Usar' : 'Agregar'}</button>
      </div>
    </div>
  );
}
