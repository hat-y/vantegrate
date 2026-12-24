'use client';

/**
 * ModelCombobox — searchable single-select for OpenRouter model ids.
 *
 * Why a custom component:
 *   The page receives a model catalog (list of string ids) from
 *   an upstream catalog. With ~27 entries today
 *   and the catalog likely to grow, a plain `<select>` becomes
 *   unwieldy. GitHub/Linear/Notion solve this with a
 *   *combobox-with-typeahead*: a text input that filters a dropdown
 *   as you type. Building one in-house keeps the bundle thin and
 *   preserves the product's Tailwind v4 design tokens.
 *
 * Behavior:
 *   - Click or focus the input — dropdown opens with all options.
 *   - Typing filters the dropdown (case-insensitive substring match).
 *   - ArrowDown / ArrowUp navigate the visible options.
 *   - Enter selects the highlighted option of the open list; Escape closes without
 *     committing. Tab moves focus out and closes.
 *   - The current `value` is preserved verbatim even if it is not in
 *     `options` (the LWC legacy lets users type a model id by hand);
 *     when that happens the dropdown shows a single "Usar: <value>"
 *     pill so the value is never lost from view.
 *   - Click outside closes the dropdown.
 *
 * Trailing control per row:
 *   - Optional `renderOptionExtra(modelId)` lets callers inject a
 *     secondary control (e.g. "Agregar a jueces") without affecting
 *     the candidate-commits logic. The container around the trailing
 *     control absorbs `mousedown` to keep the row's commit handler
 *     from firing. Arrow keys / Enter / Escape semantics are unchanged.
 *
 * Accessibility:
 *   - role="combobox" on the input wrapper with aria-expanded +
 *     aria-controls.
 *   - role="listbox" on the dropdown + role="option" per row with
 *     aria-selected for the highlighted one.
 *   - The input has aria-autocomplete="list" so screen readers
 *     announce the typeahead semantics.
 *
 * No external deps. No new colors. Tailwind tokens only.
 */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModelComboboxProps {
  value: string;
  options: string[];
  onChange: (next: string) => void;
  placeholder?: string;
  /** When true, the picked option commits and the dropdown closes. */
  disabled?: boolean;
  /**
   * When false, only catalogue options can be committed (no free-typed
   * value, no "valor actual" orphan pill). Lookup fields use this so the
   * user must pick an existing related record.
   */
  allowFreeEntry?: boolean;
  /** Optional id used by aria-controls; auto-generated when omitted. */
  id?: string;
  /** The accessible name when there is no <label>. */
  label?: string;
  invalid?: boolean;
  /**
   * Optional trailing control rendered at the end of each option row
   * (e.g. an "Agregar a jueces" button on the candidates dropdown).
   * Click handlers on the rendered control should `stopPropagation()`
   * to avoid triggering the row's commit; the row wrapping also
   * absorbs `mousedown` as a belt-and-braces guarantee.
   */
  renderOptionExtra?: (modelId: string) => ReactNode;
  /**
   * For catalogues of ids (record lookups): `options` and `value` are ids and this gives the text
   * to show and search. Choosing is always by id, so two equal texts stay two options. Erasing the
   * text and leaving commits `''`.
   */
  labelOf?: (option: string) => string;
  /** A second text of an option, after its name. */
  detailOf?: (option: string) => string | undefined;
  /** An option that is shown but cannot be chosen; say why next to the field. */
  blockedOf?: (option: string) => boolean;
  /** For catalogues the server also searches: `options` are then what it answered. */
  search?: {
    /** What the person typed; `null` when the typing is over. */
    onType: (text: string | null) => void;
    /** `options` already match the text, so they are not filtered again by their label. */
    matched: boolean;
    /** The list may still be the previous text's: Enter chooses only what was walked to. */
    pending: boolean;
    /** `options` are the whole catalogue meanwhile: what matches here can be chosen at once. */
    whole?: boolean;
    /** What the list says under its options. */
    note?: string;
  };
}

const CHOOSE = 'Elegí una opción de la lista o borrá lo escrito.';

export default function ModelCombobox({
  value,
  options,
  onChange,
  placeholder = 'Buscar o escribir modelo…',
  disabled = false,
  allowFreeEntry = true,
  id,
  label,
  invalid,
  renderOptionExtra,
  labelOf,
  detailOf,
  blockedOf,
  search: remote,
}: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [walked, setWalked] = useState(false);
  // The person asked to go on with a text that is not a choice.
  const [refused, setRefused] = useState(false);
  // What the person typed, against the value it was typed over; `null` shows the value. The ref is
  // for blur, which can run before the next render.
  const [draft, setDraftState] = useState<{ over: string; text: string } | null>(null);
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setRefused(false);
    setDraftState(next === null ? null : { over: value, text: next });
    remote?.onType(next);
  };
  const typed = draft && draft.over === value ? draft.text : null;
  // Of a catalogue only a choice counts: a text left unchosen stays, and whoever saves is stopped.
  const unchosen = Boolean(labelOf && typed?.trim());
  const text = typed ?? (labelOf ? labelOf(value) : value);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const autoId = useId();
  const listId = autoId;
  const inputId = id ?? `model-combobox-${autoId}`;

      // Position for the portal'd dropdown — measured off the input rect so
      // the listbox escapes any parent overflow:hidden (modal panel) and
      // border-radius clipping (sub-cards). Recomputed on open and on
      // resize/scroll while open.
      const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
      useLayoutEffect(() => {
        if (!open) return;
        const measure = () => {
          const r = inputRef.current?.getBoundingClientRect();
          if (!r) return;
          // Prefer below the input; flip above if it would overflow the viewport.
          const LISTBOX_H = 240; // matches max-h-60
          const spaceBelow = window.innerHeight - r.bottom;
          const top =
            spaceBelow >= LISTBOX_H + 8
              ? r.bottom + 4
              : Math.max(8, r.top - LISTBOX_H - 4);
          setPos({ top, left: r.left, width: r.width });
        };
        measure();
        window.addEventListener('resize', measure);
        window.addEventListener('scroll', measure, true);
        return () => {
          window.removeEventListener('resize', measure);
          window.removeEventListener('scroll', measure, true);
        };
      }, [open]);
  // Click outside — close.
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
        // Restore the controlled value text. A lookup does it on blur, which also commits an erased text.
        if (!labelOf) {
          draftRef.current = null;
          setDraftState(null);
        }
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open, labelOf]);

  const search = typed ?? (labelOf ? '' : value);
  const matched = remote?.matched ?? false;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || matched) return options;
    return options.filter((o) => (labelOf ? labelOf(o) : o).toLowerCase().includes(q));
  }, [search, options, labelOf, matched]);

  const visible = useMemo(() => {
    const items = filtered.map((m) => ({ modelId: m, isFree: false }));
    // When the controlled value is not in `options`, surface it as a
    // synthetic "use as typed" pill so it can't be lost from view. Only
    // append it when the user is not currently typing a query that
    // already filters out the controlled value (otherwise the pill is
    // redundant noise). Lookups disable this — pick from the catalogue.
    const valueIsFree =
      allowFreeEntry && value.length > 0 && !options.includes(value);
    if (valueIsFree && search.trim().length === 0) {
      return items.concat([{ modelId: value, isFree: true }]);
    }
    return items;
  }, [filtered, value, options, search, allowFreeEntry]);

  // Still the previous text's list, or nothing to show yet: Enter chooses only what was walked to.
  const waiting = Boolean(remote?.pending && !(remote.whole && filtered.length > 0));

  function commit(next: string) {
    if (next && blockedOf?.(next)) return;
    onChange(next);
    setDraft(null);
    setOpen(false);
    inputRef.current?.focus();
  }

  /**
   * Absorb mousedown on the trailing-control container so the row's own
   * `onMouseDown` (which commits the candidate selection) never runs
   * when the user is interacting with the extra button. The trailing
   * control's own `onClick` should also call `stopPropagation()` as
   * a belt-and-braces guarantee.
   */
  function swallowRowEvent(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
  }

  function openAtValue() {
    setOpen(true);
    setWalked(false);
    setHighlight(Math.max(0, options.indexOf(value)));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) return openAtValue();
      setWalked(true);
      setHighlight((h) => (visible.length === 0 ? 0 : waiting && !walked ? 0 : (h + 1) % visible.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return openAtValue();
      setWalked(true);
      setHighlight((h) => (h <= 0 ? Math.max(0, visible.length - 1) : h - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      // Closed, there is nothing to pick: whoever holds the field may use the key (inline edit saves).
      if (!open && !unchosen) return;
      if (labelOf && typed === '' && value) {
        e.stopPropagation();
        return commit('');
      }
      if (unchosen) {
        e.stopPropagation();
        if (waiting && !walked) return;
        const choosable = visible.filter((item) => !blockedOf?.(item.modelId));
        // With ⌘ or Ctrl the first of several is nobody's choice unless it was walked to.
        const highlighted = open && (walked || !(e.metaKey || e.ctrlKey)) ? visible[highlight] : undefined;
        const pick = highlighted ?? (choosable.length === 1 ? choosable[0] : undefined);
        if (pick) return commit(pick.modelId);
        setOpen(true);
        setRefused(true);
        return;
      }
      // Nothing typed and nothing marked: the key goes on to whoever holds the field.
      const nothing = labelOf && typed !== null && !walked;
      const pick = nothing || (waiting && !walked) ? undefined : visible[highlight];
      if (!pick) {
        if (labelOf) return setOpen(false);
        return;
      }
      e.stopPropagation();
      commit(pick.modelId);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setDraft(null);
      inputRef.current?.blur();
      return;
    }
  }

  return (
    <div ref={wrapRef} className="relative flex-grow">
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-expanded={open && visible.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          setOpen(true);
          setWalked(false);
          setHighlight(0);
        }}
        aria-label={label}
        aria-invalid={invalid || unchosen || undefined}
        data-problem={unchosen ? CHOOSE : undefined}
        onFocus={(e) => {
          if (unchosen) setRefused(true);
          // Where a window starts, the list waits for a press or a letter: it would cover the rest.
          if (!e.target.hasAttribute('data-autofocus')) setOpen(true);
          // A record that is not in the list, or none, marks nothing: Enter alone must not choose one.
          setHighlight(labelOf ? options.indexOf(value) : 0);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          if (!labelOf) return;
          if (draftRef.current?.trim() === '' && value) onChange('');
          if (!draftRef.current?.trim()) setDraft(null);
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm focus:ring-1 focus:ring-primary focus:border-primary outline-none text-text-main placeholder:text-text-muted disabled:opacity-50"
      />
      {unchosen && (refused || !open) ? (
        <p role="alert" className="mt-1 text-sm text-status-danger">
          {CHOOSE}
        </p>
      ) : null}
      {open && pos && (visible.length > 0 || remote?.note || (search.trim().length > 0 && filtered.length === 0)) ? createPortal(
        <ul
          id={listId}
          role="listbox"
          aria-label={labelOf ? 'Opciones' : 'Modelos disponibles'}
          style={{
                position: 'fixed',
                top: pos.top,
                left: pos.left,
                width: pos.width,
                // Above the Modal dialog (z-[100] in Modal.tsx) and below
                // Toast (z-[9999] in Toast.tsx). Defined tokens top out at
                // --z-toast: 60; this matches the existing codebase
                // convention for elements above the modal but below toast.
                zIndex: 110,
              }}
              className="max-h-60 overflow-y-auto bg-surface border border-border-subtle rounded-lg shadow-card py-1 text-sm"
        >
          {visible.map((item, idx) => {
            const selected = item.modelId === value;
            const highlighted = idx === highlight && !(waiting && !walked);
            return (
              <li
                key={`${item.modelId}-${item.isFree ? 'free' : 'opt'}`}
                role="option"
                aria-selected={highlighted}
                aria-disabled={blockedOf?.(item.modelId) || undefined}
                onMouseEnter={() => setHighlight(idx)}
                onMouseDown={(e) => {
                  // mousedown to beat the input's blur.
                  e.preventDefault();
                  commit(item.modelId);
                }}
                className={
                  'flex items-center gap-2 px-3 py-1.5 ' +
                  (blockedOf?.(item.modelId) ? 'cursor-not-allowed opacity-60 ' : 'cursor-pointer ') +
                  (highlighted ? 'bg-surface-alt' : 'bg-transparent') +
                  ' ' +
                  (selected ? 'text-primary font-semibold' : 'text-text-main')
                }
              >
                <span className="truncate flex-grow">{labelOf ? labelOf(item.modelId) : item.modelId}</span>
                {detailOf?.(item.modelId) ? (
                  <span className="shrink-0 text-xs tabular-nums text-text-muted">{detailOf(item.modelId)}</span>
                ) : null}
                {item.isFree ? (
                  <span className="text-xs text-text-muted">(valor actual)</span>
                ) : selected ? (
                  <span className="text-xs text-primary">✓</span>
                ) : null}
                {renderOptionExtra ? (
                  <span
                    // Absorb mousedown so the row's commit handler never
                    // fires while the user is interacting with the extra
                    // control. The control's own onClick should also
                    // stopPropagation() as a belt-and-braces safety net.
                    onMouseDown={swallowRowEvent}
                    className="flex items-center justify-end"
                  >
                    {renderOptionExtra(item.modelId)}
                  </span>
                ) : null}
              </li>
            );
          })}
          {filtered.length === 0 && search.trim().length > 0 && !waiting ? (
            <li className="px-3 py-2 text-text-muted text-xs italic">
              {allowFreeEntry
                ? <>Sin coincidencias — Enter para usar &quot;{search}&quot; literal.</>
                : 'Sin coincidencias'}
            </li>
          ) : null}
          {remote?.note ? (
            <li role="status" className="px-3 py-2 text-text-muted text-xs">
              {remote.note}
            </li>
          ) : null}
        </ul>,
        document.body,
      ) : null}
    </div>
  );
}
