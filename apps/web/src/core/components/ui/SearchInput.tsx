'use client';

// ---------------------------------------------------------------------------
// SearchInput.tsx — reusable search input primitive.
//
// Controlled input with an optional debounced callback. Type scale matches
// EntityActionsMenu / FilterDropdown (text-sm) so the registry toolbar
// reads as one control family.
//
// Lives in `src/core/components/ui/` because the pattern is generic — any
// list surface that wants a search box can compose it. The legacy
// `src/custom/components/SearchInput` re-exports this component.
//
// PR3b: the parent toolbar now passes `ariaLabel="Buscar en registros"` and
// `placeholder="Buscar en registros…"` to reflect the server-side search
// scope (REQ-FE-SEARCH-002). Defaults stay unchanged for non-entity uses.
// ---------------------------------------------------------------------------

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

export interface SearchInputProps {
  /** Controlled value. The parent owns the source of truth. */
  value: string;
  /** Fires immediately on every keystroke. */
  onChange: (value: string) => void;
  /**
   * Fires after the value has been stable for `debounceMs` milliseconds.
   * Optional — when omitted the input is purely controlled.
   */
  onDebouncedChange?: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  /** Debounce window in milliseconds. Defaults to 250. */
  debounceMs?: number;
  /** Optional test id for the search input element. */
  testId?: string;
  /** What «/» takes it for: the search of the list (default) or of a section of the page. */
  scope?: 'list' | 'section';
}

export default function SearchInput({
  value,
  onChange,
  onDebouncedChange,
  placeholder = 'Buscar...',
  ariaLabel = 'Buscar',
  debounceMs = 250,
  testId,
  scope = 'list',
}: SearchInputProps) {
  // What the user is typing. It is tagged with the `value` prop it was typed
  // against, so when the parent pushes a new value (e.g. router replace ->
  // new ?q=) the draft is dropped and the prop wins — derived, no effect.
  const [draft, setDraft] = useState<{ source: string; text: string } | null>(
    null,
  );
  const text = draft && draft.source === value ? draft.text : value;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latest callback, read by the timer. Updated in a layout effect so renders stay
  // pure and a new callback identity never re-arms the timer.
  const onDebouncedChangeRef = useRef(onDebouncedChange);
  useLayoutEffect(() => {
    onDebouncedChangeRef.current = onDebouncedChange;
  }, [onDebouncedChange]);

  // Timers are an external system: cancel any pending one on unmount.
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleChange = (next: string) => {
    setDraft({ source: value, text: next });
    onChange(next);
    if (!onDebouncedChange) return;
    // Debounce is armed by the user typing (not on mount or on external
    // value changes), so a mount never echoes the initial value back.
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onDebouncedChangeRef.current?.(next);
    }, debounceMs);
  };

  const handleClear = () => {
    setDraft({ source: value, text: '' });
    onChange('');
    if (onDebouncedChange) {
      // Fire immediately on explicit clear so the URL is reset without
      // waiting for the debounce window.
      if (timerRef.current) clearTimeout(timerRef.current);
      onDebouncedChange('');
    }
  };

  return (
    <div className="relative flex items-center">
      <Search
        className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted pointer-events-none"
        aria-hidden="true"
      />
      <input
        type="search"
        value={text}
        onChange={(e) => handleChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        data-testid={testId}
        data-search={scope}
        className="h-11 sm:h-9 w-full pl-9 pr-8 text-sm bg-surface text-text-main rounded-md border border-border-subtle focus:outline-none focus:ring-2 focus:ring-primary/40 placeholder:text-text-subtle"
      />
      {text && (
        <button
          type="button"
          aria-label="Limpiar búsqueda"
          onClick={handleClear}
          className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex size-11 items-center justify-center sm:right-1 sm:size-7 text-text-muted hover:text-text-main rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
