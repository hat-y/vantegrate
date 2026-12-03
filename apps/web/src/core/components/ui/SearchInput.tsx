'use client';

// ---------------------------------------------------------------------------
// SearchInput.tsx — reusable search input primitive.
//
// Controlled input with an optional debounced callback. Type scale matches
// EntityActionsMenu / FilterDropdown (text-sm) so the registry toolbar
// reads as one control family.
//
// Lives in `src/custom/components/` (not under `entity/`) because the
// pattern is generic — any list surface that wants a search box can
// compose it.
//
// PR3b: the parent toolbar now passes `ariaLabel="Buscar en registros"` and
// `placeholder="Buscar en registros…"` to reflect the server-side search
// scope (REQ-FE-SEARCH-002). Defaults stay unchanged for non-entity uses.
// ---------------------------------------------------------------------------

import React, { useEffect, useRef, useState } from 'react';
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
}

export default function SearchInput({
  value,
  onChange,
  onDebouncedChange,
  placeholder = 'Buscar...',
  ariaLabel = 'Buscar',
  debounceMs = 250,
  testId,
}: SearchInputProps) {
  // Local mirror so the input feels responsive even when the upstream
  // source (e.g. URL searchParams) only updates after a debounced push.
  const [internalValue, setInternalValue] = useState(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Skip the debounce fire on the first render — otherwise every mount would
  // echo the initial value back to the URL, even when the parent already
  // has the correct value.
  const mountedRef = useRef(false);

  // Sync external -> internal whenever the controlled value changes
  // (e.g. router replace -> re-render with new ?q=).
  useEffect(() => {
    setInternalValue(value);
  }, [value]);

  // Debounced push of the latest internal value.
  useEffect(() => {
    if (!onDebouncedChange) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onDebouncedChange(internalValue);
    }, debounceMs);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [internalValue, onDebouncedChange, debounceMs]);

  const handleClear = () => {
    setInternalValue('');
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
        value={internalValue}
        onChange={(e) => {
          setInternalValue(e.target.value);
          onChange(e.target.value);
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        data-testid={testId}
        className="w-full pl-9 pr-8 py-2 text-sm bg-surface text-text-main rounded-md border border-border-subtle focus:outline-none focus:ring-2 focus:ring-primary/40 placeholder:text-text-subtle"
      />
      {internalValue && (
        <button
          type="button"
          aria-label="Limpiar búsqueda"
          onClick={handleClear}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-text-muted hover:text-text-main rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
