'use client';

// ---------------------------------------------------------------------------
// FilterPanel.tsx — criteria panel behind the toolbar's funnel button.
//
// Replaces the per-field widget strip: instead of one control per filterable
// field crowding the toolbar, the user opens one panel and composes criteria
// as `campo · operador · valor` rows, the way a console list view works.
//
// The panel edits a local draft and commits every row in a single URL write
// (`setFilters`). A per-row write would race on a stale searchParams snapshot
// and only the last row would survive.
//
// Default logic is AND. With 2+ criteria the panel offers Y / O / lógica
// personalizada (lisp `AND(1,OR(2,3))`, depth ≤ 2). See filterLogic.ts.
//
// Dispatch is on `field.kind` only; the panel never branches on the object
// (REQ-GEN-009).
// ---------------------------------------------------------------------------

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RefObject, SelectHTMLAttributes } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { picklistOptionsFromField } from '@/core/lib/registry/picklistLabels';
import {
  type FilterCriterion,
  type PanelOperator,
  defaultOperatorForKind,
  isCriterionComplete,
  operatorArity,
  operatorsForField,
} from '@/core/lib/filterOperators';
import {
  type FilterLogicMode,
  describeFilterLogicError,
  filterLogicForUrl,
} from '@/core/lib/filterLogic';
import FilterPanelMultiSelect from './FilterPanelMultiSelect';

export interface FilterPanelProps {
  /** Filterable fields, already sorted by displayOrder. */
  fields: FieldDefinition[];
  /** Lookup options resolved server-side, keyed by field apiName. */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /** Draft rows seeded from the URL when the panel opened. */
  criteria: FilterCriterion[];
  onChange: (next: FilterCriterion[]) => void;
  /**
   * Called when a field becomes the subject of a row (picked or added), so the
   * owner can load its lookup options if they are not hydrated yet.
   */
  onFieldSelected?: (apiName: string) => void;
  logicMode: FilterLogicMode;
  onLogicModeChange: (mode: FilterLogicMode) => void;
  /** Custom lisp string when mode === 'custom'. */
  customLogic: string;
  onCustomLogicChange: (next: string) => void;
  /**
   * Whether the Y/O/Personalizada editor is open. Default is closed (AND
   * implícito), like Salesforce's "Add Filter Logic" reveal.
   */
  logicEditorOpen: boolean;
  onLogicEditorOpen: () => void;
  /** Collapse the editor and return to implicit AND. */
  onLogicEditorClose: () => void;
  /**
   * When false, hide "Agregar filtro lógico" entirely (AND-only surfaces
   * such as Chat Console). Default true for EntityList.
   */
  allowFilterLogic?: boolean;
  /**
   * Commit the draft. Receives the panel's current criteria so we never apply
   * a stale closure from the trigger (typing then clicking Aplicar quickly).
   */
  onApply: (payload: {
    criteria: FilterCriterion[];
    logicMode: FilterLogicMode;
    customLogic: string;
  }) => void;
  /** Drop every criterion and commit. */
  onClearAll: () => void;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** `end` lines the panel's right edge up with the button. `start` lines up the left edges. */
  align?: 'start' | 'end';
  /** Empty-state copy when there are no draft criteria. */
  emptyMessage?: string;
  /**
   * Opt-in: «es alguno de» on a picklist lists its options to tick, up to the number given for
   * that field apiName. Without it the panel draws a single select.
   */
  multipleChoice?: Record<string, number>;
}

const PANEL_MAX_WIDTH = 384;
const PANEL_GAP = 8;
const VIEWPORT_EDGE = 12;
const PANEL_MAX_HEIGHT = 512;

interface PanelBox {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

const INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-md border border-border-subtle bg-surface px-2.5 text-sm text-text-main transition-colors placeholder:text-text-placeholder hover:border-border-strong focus:outline-none focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/40';

const SELECT_CLASS =
  'h-9 w-full min-w-0 cursor-pointer appearance-none rounded-md border border-border-subtle bg-surface py-0 pl-2.5 pr-8 text-sm text-text-main transition-colors hover:border-border-strong focus:outline-none focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50';

/** Native select with console chrome — hides the OS chevron, adds ours. */
function PanelSelect({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>): React.ReactElement {
  return (
    <div className={`relative min-w-0 ${className ?? 'w-full'}`}>
      <select {...props} className={SELECT_CLASS}>
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
        aria-hidden="true"
        strokeWidth={2}
      />
    </div>
  );
}

function fieldByApiName(
  fields: FieldDefinition[],
  apiName: string,
): FieldDefinition | undefined {
  return fields.find((f) => f.apiName === apiName);
}

/** Picklist `config.options` normalized to `{ value, label }`. */
function picklistOptions(field: FieldDefinition): Array<{ value: string; label: string }> {
  return field.config ? picklistOptionsFromField(field) : [];
}

/**
 * A text/number field with resolved options is a reference even when the
 * schema delivers it as plain text (stale FK seeds). It keeps its own kind and
 * operators — a saved `contains` or free-text criterion must keep working — and
 * only offers the option select where an option id is the value (eq / in).
 */
function isPromotedToLookup(
  field: FieldDefinition,
  options: Array<{ value: string; label: string }> | undefined,
): boolean {
  return (
    Boolean(options && options.length > 0) &&
    (field.kind === 'text' || field.kind === 'number')
  );
}

function valueOptionsFor(
  field: FieldDefinition,
  operator: PanelOperator,
  options: Array<{ value: string; label: string }> | undefined,
): Array<{ value: string; label: string }> | undefined {
  if (!options || options.length === 0) return undefined;
  if (isPromotedToLookup(field, options)) {
    return operator === '__eq' || operator === '__in' ? options : undefined;
  }
  return options;
}

/** Operator a new row on this field starts on (promoted fields start on eq). */
function startOperator(
  field: FieldDefinition,
  options: Array<{ value: string; label: string }> | undefined,
): PanelOperator {
  return isPromotedToLookup(field, options) ? '__eq' : defaultOperatorForKind(field.kind);
}

// ─── Value inputs (dispatch on field.kind × operator arity) ─────────────────

function ValueInput({
  field,
  operator,
  value,
  onChange,
  lookupOptions,
  multipleChoice,
}: {
  multipleChoice?: Record<string, number>;
  field: FieldDefinition;
  operator: PanelOperator;
  value: string;
  onChange: (next: string) => void;
  lookupOptions?: Array<{ value: string; label: string }>;
}): React.ReactElement | null {
  const arity = operatorArity(field.kind, operator);
  const label = displayFieldLabel(field);

  if (arity === 'none') return null;

  if (arity === 'range') {
    const [from = '', to = ''] = value.split(',');
    const inputType = field.kind === 'date' ? 'date' : 'number';
    return (
      <div className="flex items-center gap-1.5">
        <input
          type={inputType}
          step="any"
          value={from}
          onChange={(e) => onChange(`${e.target.value},${to}`)}
          aria-label={`${label} desde`}
          className={`${INPUT_CLASS} flex-1`}
        />
        <span className="shrink-0 text-xs text-text-muted">y</span>
        <input
          type={inputType}
          step="any"
          value={to}
          onChange={(e) => onChange(`${from},${e.target.value}`)}
          aria-label={`${label} hasta`}
          className={`${INPUT_CLASS} flex-1`}
        />
      </div>
    );
  }

  if (field.kind === 'picklist') {
    const options = picklistOptions(field);
    if (multipleChoice && operator === '__in') {
      return (
        <FilterPanelMultiSelect
          label={`Valor de ${label}`}
          options={options}
          value={value}
          max={multipleChoice[field.apiName]}
          onChange={onChange}
        />
      );
    }
    return (
      <PanelSelect
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Valor de ${label}`}
      >
        <option value="">Elegí un valor</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </PanelSelect>
    );
  }

  if (field.kind === 'boolean') {
    return (
      <PanelSelect
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Valor de ${label}`}
      >
        <option value="">Elegí un valor</option>
        <option value="true">Sí</option>
        <option value="false">No</option>
      </PanelSelect>
    );
  }

  if (lookupOptions && lookupOptions.length > 0) {
    return (
      <PanelSelect
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Valor de ${label}`}
      >
        <option value="">Elegí un valor</option>
        {lookupOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </PanelSelect>
    );
  }

  const inputType =
    field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text';

  return (
    <input
      type={inputType}
      step={inputType === 'number' ? 'any' : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={
        arity === 'list'
          ? 'valores separados por coma'
          : field.kind === 'text'
            ? `Texto en ${label}`
            : undefined
      }
      aria-label={`Valor de ${label}`}
      className={INPUT_CLASS}
    />
  );
}

// ─── Panel ──────────────────────────────────────────────────────────────────

export default function FilterPanel({
  fields,
  lookupOptions: allLookupOptions,
  criteria,
  onChange,
  onFieldSelected,
  logicMode,
  onLogicModeChange,
  customLogic,
  onCustomLogicChange,
  logicEditorOpen,
  onLogicEditorOpen,
  onLogicEditorClose,
  allowFilterLogic = true,
  onApply,
  onClearAll,
  onClose,
  triggerRef,
  align = 'end',
  emptyMessage = 'Sin filtros. Agregá una condición para acotar la lista.',
  multipleChoice,
}: FilterPanelProps): React.ReactElement {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<PanelBox & { placed: boolean }>({
    top: 0,
    left: 0,
    width: PANEL_MAX_WIDTH,
    maxHeight: PANEL_MAX_HEIGHT,
    placed: false,
  });
  // A record the person cannot see is not something to filter by.
  const lookupOptions = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(allLookupOptions ?? {}).map(([key, list]) => [
          key,
          list.filter((o) => !(o as LookupOption).unresolved),
        ]),
      ),
    [allLookupOptions],
  );
  const canOfferLogic = allowFilterLogic && criteria.length >= 2;
  const showLogic = canOfferLogic && logicEditorOpen;

  const incompleteCount = criteria.filter((c) => {
    const field = fieldByApiName(fields, c.field);
    return field ? !isCriterionComplete(field.kind, c.operator, c.value) : true;
  }).length;
  const completeCount = criteria.length - incompleteCount;

  const logicError = useMemo(() => {
    if (!showLogic || logicMode !== 'custom') return null;
    // Custom ordinals must match the leaves that actually apply. Incomplete
    // rows are dropped on commit — block here so we never silent-AND.
    if (incompleteCount > 0) {
      return 'Completá todas las condiciones antes de usar lógica personalizada.';
    }
    try {
      filterLogicForUrl('custom', completeCount, customLogic);
      return null;
    } catch (err) {
      return describeFilterLogicError(err);
    }
  }, [showLogic, logicMode, customLogic, completeCount, incompleteCount]);

  const recomputePosition = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(PANEL_MAX_WIDTH, window.innerWidth - VIEWPORT_EDGE * 2);
    const preferred = align === 'start' ? rect.left : rect.right - width;
    const left = Math.max(VIEWPORT_EDGE, Math.min(preferred, window.innerWidth - width - VIEWPORT_EDGE));
    const below = rect.bottom + PANEL_GAP;
    const room = window.innerHeight - below - VIEWPORT_EDGE;
    // Too low to open downwards: it takes the height it needs from the bottom of the screen.
    const maxHeight = Math.min(PANEL_MAX_HEIGHT, room >= 240 ? room : window.innerHeight - VIEWPORT_EDGE * 2);
    const top = room >= 240 ? below : window.innerHeight - VIEWPORT_EDGE - maxHeight;
    setPosition({ top, left, width, maxHeight, placed: true });
  };

  useLayoutEffect(() => {
    recomputePosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyDisabled = Boolean(logicError);

  const commitApply = (): void => {
    if (applyDisabled) return;
    onApply({ criteria, logicMode, customLogic });
  };

  useEffect(() => {
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      // Enter in a value input applies. Skip SELECT (Enter confirms the option)
      // and BUTTON (native activation already fires click).
      if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (!target || !panelRef.current?.contains(target)) return;
      if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.tagName === 'BUTTON') {
        return;
      }
      e.preventDefault();
      commitApply();
    }
    function handleScrollOrResize() {
      recomputePosition();
    }
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, criteria, logicMode, customLogic, applyDisabled]);

  const addCriterion = (): void => {
    const first = fields[0];
    if (!first) return;
    onFieldSelected?.(first.apiName);
    onChange([
      ...criteria,
      {
        id: `draft-${Date.now()}-${criteria.length}`,
        field: first.apiName,
        operator: startOperator(first, lookupOptions?.[first.apiName]),
        value: '',
      },
    ]);
  };

  const updateCriterion = (id: string, patch: Partial<FilterCriterion>): void => {
    onChange(criteria.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const removeCriterion = (id: string): void => {
    const next = criteria.filter((c) => c.id !== id);
    onChange(next);
    // Custom logic needs two rows: with fewer it goes back to «all of them».
    if (next.length < 2 && logicEditorOpen) onLogicEditorClose();
  };

  const headerHint =
    !showLogic || logicMode === 'and'
      ? 'Se cumplen todas las condiciones'
      : logicMode === 'or'
        ? 'Se cumple alguna de las condiciones'
        : 'Lógica personalizada';

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Filtros"
      data-testid="filter-panel"
      style={{
        position: 'fixed',
        top: position.top,
        left: position.left,
        width: position.width,
        maxHeight: position.maxHeight,
        zIndex: 9999,
        visibility: position.placed ? 'visible' : 'hidden',
      }}
      className="overflow-y-auto rounded-lg border border-border-subtle bg-surface shadow-card"
    >
      <header className="flex items-baseline justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <h2 className="font-display text-sm font-semibold text-text-main">Filtros</h2>
        <p className="text-xs text-text-muted">{headerHint}</p>
      </header>

      <div className="px-4 py-3">
        {criteria.length === 0 ? (
          <p
            data-testid="filter-panel-empty"
            className="rounded-md border border-dashed border-border-subtle px-3 py-6 text-center text-sm text-text-muted"
          >
            {emptyMessage}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {criteria.map((criterion, index) => {
              const field = fieldByApiName(fields, criterion.field);
              if (!field) return null;
              const operators = operatorsForField(field);
              const label = displayFieldLabel(field);
              return (
                <li
                  key={criterion.id}
                  data-testid={`filter-criterion-${criterion.field}`}
                  className="rounded-md border border-border-subtle bg-surface-workspace p-2.5"
                >
                  <div className="flex items-start gap-2">
                    {showLogic ? (
                      <span
                        className="flex h-9 w-5 shrink-0 items-center justify-center text-xs font-semibold tabular-nums text-text-muted"
                        aria-hidden="true"
                      >
                        {index + 1}
                      </span>
                    ) : null}
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <PanelSelect
                        value={criterion.field}
                        onChange={(e) => {
                          const nextField = fieldByApiName(fields, e.target.value);
                          if (!nextField) return;
                          onFieldSelected?.(nextField.apiName);
                          updateCriterion(criterion.id, {
                            field: nextField.apiName,
                            operator: startOperator(nextField, lookupOptions?.[nextField.apiName]),
                            value: '',
                          });
                        }}
                        aria-label={`Campo de la condición ${label}`}
                      >
                        {fields.map((f) => (
                          <option key={f.id} value={f.apiName}>
                            {displayFieldLabel(f)}
                          </option>
                        ))}
                      </PanelSelect>
                      <PanelSelect
                        value={criterion.operator}
                        onChange={(e) =>
                          updateCriterion(criterion.id, {
                            operator: e.target.value as PanelOperator,
                            value: '',
                          })
                        }
                        aria-label={`Operador de ${label}`}
                      >
                        {operators.map((op) => (
                          <option key={op.value} value={op.value}>
                            {op.label}
                          </option>
                        ))}
                      </PanelSelect>
                      <ValueInput
                        multipleChoice={multipleChoice}
                        field={field}
                        operator={criterion.operator}
                        value={criterion.value}
                        onChange={(next) => updateCriterion(criterion.id, { value: next })}
                        lookupOptions={valueOptionsFor(field, criterion.operator, lookupOptions?.[field.apiName])}
                      />
                      {field.help && (field.config as { counted?: boolean } | null)?.counted ? (
                        <p className="text-xs text-text-muted">{field.help}</p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeCriterion(criterion.id)}
                      aria-label={`Quitar condición de ${label}`}
                      data-testid={`filter-criterion-remove-${criterion.field}`}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <button
          type="button"
          onClick={addCriterion}
          disabled={fields.length === 0}
          data-testid="filter-panel-add"
          className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-primary-strong disabled:cursor-not-allowed disabled:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Agregar condición
        </button>

        {canOfferLogic && !logicEditorOpen ? (
          <button
            type="button"
            onClick={onLogicEditorOpen}
            data-testid="filter-logic-add"
            className="mt-2 block text-sm font-medium text-primary transition-colors hover:text-primary-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
          >
            Agregar filtro lógico
          </button>
        ) : null}

        {showLogic ? (
          <div className="mt-3 space-y-2 border-t border-border-subtle pt-3" data-testid="filter-logic-controls">
            <div className="flex items-baseline justify-between gap-2">
              <label className="block text-xs font-medium text-text-muted" htmlFor="filter-logic-mode">
                Lógica de filtros
              </label>
              <button
                type="button"
                onClick={onLogicEditorClose}
                data-testid="filter-logic-remove"
                className="text-[11px] font-medium text-text-muted transition-colors hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
              >
                Quitar
              </button>
            </div>
            <PanelSelect
              id="filter-logic-mode"
              data-testid="filter-logic-mode"
              value={logicMode}
              onChange={(e) => onLogicModeChange(e.target.value as FilterLogicMode)}
              aria-describedby="filter-logic-hint"
            >
              <option value="and">Todas las condiciones (Y)</option>
              <option value="or">Cualquiera de las condiciones (O)</option>
              <option value="custom">Personalizada (combinar Y y O)…</option>
            </PanelSelect>
            {logicMode !== 'custom' ? (
              <p id="filter-logic-hint" className="text-[11px] leading-snug text-text-muted">
                {logicMode === 'and'
                  ? 'El registro tiene que cumplir todas las filas. Si necesitás mezclar Y y O, elegí Personalizada.'
                  : 'Alcanza con que cumpla cualquiera de las filas. Si necesitás mezclar Y y O, elegí Personalizada.'}
              </p>
            ) : (
              <div className="space-y-1.5">
                <p id="filter-logic-hint" className="text-[11px] leading-snug text-text-muted">
                  Combiná las filas por su número (#1, #2…). Ejemplo: activo (#1) y además Sur
                  (#2) o Norte (#3) →{' '}
                  <span className="font-mono text-text-main">AND(1,OR(2,3))</span>. Tenés que
                  usar todos los números; solo un grupo anidado.
                </p>
                <input
                  type="text"
                  data-testid="filter-logic-custom"
                  value={customLogic}
                  onChange={(e) => onCustomLogicChange(e.target.value)}
                  placeholder="AND(1,OR(2,3))"
                  aria-label="Expresión de lógica de filtros"
                  aria-describedby="filter-logic-hint"
                  aria-invalid={Boolean(logicError)}
                  className={`${INPUT_CLASS} font-mono text-xs`}
                />
                {logicError ? (
                  <p className="text-xs text-status-danger" role="alert" data-testid="filter-logic-error">
                    {logicError}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {incompleteCount > 0 && !(showLogic && logicMode === 'custom') ? (
          <p className="mt-2 text-xs text-text-muted" role="status">
            {incompleteCount === 1
              ? 'Una condición está sin completar y no se aplicará.'
              : `${incompleteCount} condiciones están sin completar y no se aplicarán.`}
          </p>
        ) : null}
      </div>

      <footer className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
        <button
          type="button"
          onClick={onClearAll}
          disabled={criteria.length === 0}
          data-testid="filter-panel-clear"
          className="text-sm font-medium text-text-muted transition-colors hover:text-text-main disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
        >
          Quitar todo
        </button>
        <button
          type="button"
          // preventDefault keeps the value input from blurring away the last
          // keystroke in some browsers before React commits it; stopPropagation
          // keeps the document mousedown-outside listener from racing the click.
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            commitApply();
          }}
          disabled={applyDisabled}
          data-testid="filter-panel-apply"
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-primary-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Aplicar
        </button>
      </footer>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(panel, document.body) : panel;
}
