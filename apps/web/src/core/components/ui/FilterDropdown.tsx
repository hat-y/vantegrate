'use client';

// ---------------------------------------------------------------------------
// FilterDropdown — toolbar picklist/boolean filter.
//
// Option type size matches EntityActionsMenu (text-sm) so registry menus
// read as one family. Trigger stays text-sm to align with + Nuevo.
//
// PR3b layout fix: the panel renders with `position: fixed` positioned from
// the trigger's bounding rect. This avoids the overflow that the previous
// `position: absolute` had on long filter lists (the trimmed card boundary
// would clip the menu). The hook recomputes on scroll/resize so the panel
// stays anchored to the trigger and never escapes the viewport.
// ---------------------------------------------------------------------------

import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Filter, ChevronDown, Check } from 'lucide-react';

export interface FilterOption {
  key: string;
  label: string;
}

interface FilterDropdownProps {
  label?: string;
  options: FilterOption[];
  activeValue: string;
  onChange: (value: string) => void;
  allKey?: string;
}

interface PanelPosition {
  top: number;
  left: number;
  width: number;
}

const PANEL_GAP = 4;
const PANEL_MIN_WIDTH = 176; // 11rem
const VIEWPORT_EDGE = 8;

export function FilterDropdown({
  label = 'Filtros',
  options,
  activeValue,
  onChange,
  allKey = 'all',
}: FilterDropdownProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PanelPosition>({
    top: 0,
    left: 0,
    width: PANEL_MIN_WIDTH,
  });

  const activeOption = options.find((o) => o.key === activeValue);
  const isFiltered = activeValue !== allKey;

  // Compute the panel position from the trigger's bounding rect. Re-run on
  // open, scroll, and resize so the panel stays anchored to the trigger and
  // never escapes the viewport.
  const recomputePosition = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const panelWidth = Math.max(rect.width, PANEL_MIN_WIDTH);
    let left = rect.left;
    // Flip horizontally if the panel would overflow the right edge.
    if (left + panelWidth > window.innerWidth - VIEWPORT_EDGE) {
      left = Math.max(VIEWPORT_EDGE, window.innerWidth - panelWidth - VIEWPORT_EDGE);
    }
    setPosition({ top: rect.bottom + PANEL_GAP, left, width: panelWidth });
  };

  useLayoutEffect(() => {
    if (!open) return;
    recomputePosition();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    function handleScrollOrResize() {
      recomputePosition();
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [open]);

  return (
    <div className="relative inline-block text-left">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-md border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
          isFiltered
            ? 'bg-primary/10 text-primary border-primary/30'
            : 'bg-surface text-text-muted border-border-subtle hover:text-text-main hover:border-border-strong'
        }`}
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        <Filter className={`w-4 h-4 ${isFiltered ? 'text-primary' : 'text-text-muted'}`} />
        <span>
          {isFiltered ? `${label}: ${activeOption?.label ?? activeValue}` : label}
        </span>
        <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="listbox"
          style={{
            position: 'fixed',
            top: position.top,
            left: position.left,
            width: position.width,
            zIndex: 9999,
          }}
          className="rounded-md border border-border-subtle bg-surface py-1 shadow-md"
        >
          {options.map((opt) => {
            const selected = opt.key === activeValue;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  onChange(opt.key);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 text-sm text-left transition-colors ${
                  selected
                    ? 'bg-primary/10 text-primary font-medium'
                    : 'text-text-main hover:bg-surface-alt'
                }`}
                role="option"
                aria-selected={selected}
              >
                <span>{opt.label}</span>
                {selected && <Check className="w-4 h-4 text-primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
