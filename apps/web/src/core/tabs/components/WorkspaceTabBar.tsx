'use client';

import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { Pin, PinOff, ChevronLeft, ChevronRight } from 'lucide-react';
import { AppIcon } from '@/core/components/AppIcon';
import { glide, useTabDrag } from './useTabDrag';

export interface WorkspaceTabItem {
  id: string;
  label: string;
  href: string | null;
  active: boolean;
  pinned: boolean;
  closeable: boolean;
  /** Epoch ms when the tab was first opened. Used for stable ordering. */
  openedAt?: number;
  /** Epoch ms when the tab was most recently pinned. Drives pinned-block order. */
  pinnedAt?: number;
  /** Source of the open action. When 'launcher' the tab bar paints a
   *  temporary "newly opened" highlight for a few seconds. */
  openedFrom?: 'launcher' | 'navigation' | 'auto';
  /** The app it belongs to, when it is not the one on screen. */
  otherApp?: { label: string; icon?: string | null };
}

export interface WorkspaceTabBarProps {
  tabs: WorkspaceTabItem[];
  onActivate: (id: string) => void;
  onClose?: (id: string) => void;
  onPin?: (id: string) => void;
  onUnpin?: (id: string) => void;
  /**
   * Reorder callback fired when the user releases a dragged tab at a new
   * position, or via Ctrl/Cmd+Shift+Arrow.
   * `toIndex` is the position within the tab's group (pinned or
   * normal) in the visible order. Omit to disable reordering.
   */
  onMove?: (id: string, toIndex: number) => void;
  /**
   * Maximum age in ms for the "newly opened" highlight. Defaults to
   * 3000ms. Set to 0 to disable the highlight entirely.
   */
  highlightWindowMs?: number;
  // Legacy props kept optional for backward compat with callers that still
  // pass them — the bar now scrolls horizontally, no overflow dropdown.
  overflowTriggerTabs?: number;
  onOpenOverflow?: () => void;
  overflowMenuOpen?: boolean;
  className?: string;
}

const DEFAULT_HIGHLIGHT_WINDOW_MS = 1000;
const HIGHLIGHT_TICK_INTERVAL_MS = 300;

// Salesforce-style tab bar. Pinned tabs sit leftmost and are always
// visible. Non-pinned tabs scroll horizontally when they overflow.
export function WorkspaceTabBar(props: WorkspaceTabBarProps) {
  const {
    tabs,
    onActivate,
    onClose,
    onPin,
    onUnpin,
    onMove,
    highlightWindowMs = DEFAULT_HIGHLIGHT_WINDOW_MS,
    className,
  } = props;

  // 1Hz tick that drives the temporary "newly opened" highlight. We
  // keep this in state (not in the parent) so the bar can fade
  // highlights on its own without forcing the whole shell to re-render
  // every second. When no launcher tabs exist we skip the interval.
  const [now, setNow] = useState<number>(() => Date.now());
  const hasHighlightable = tabs.some(
    (t) =>
      t.openedFrom === 'launcher' &&
      t.openedAt !== undefined &&
      now - t.openedAt < highlightWindowMs,
  );
  useEffect(() => {
    if (!hasHighlightable || highlightWindowMs <= 0) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, HIGHLIGHT_TICK_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [hasHighlightable, highlightWindowMs]);

  const sorted = React.useMemo(() => {
    // Pinned block: order by pinnedAt (pin time), falling back to openedAt
    // for legacy items that lack pinnedAt.
    const pinnedCmp = (a: WorkspaceTabItem, b: WorkspaceTabItem): number =>
      (a.pinnedAt ?? a.openedAt ?? 0) - (b.pinnedAt ?? b.openedAt ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    // Normal block: stable by (openedAt ASC, id ASC).
    const normalCmp = (a: WorkspaceTabItem, b: WorkspaceTabItem): number =>
      (a.openedAt ?? 0) - (b.openedAt ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const pinned = tabs.filter((t) => t.pinned).slice().sort(pinnedCmp);
    const others = tabs.filter((t) => !t.pinned).slice().sort(normalCmp);
    return [...pinned, ...others];
  }, [tabs]);

  const scrollRef = React.useRef<HTMLDivElement>(null);
  const announceRef = React.useRef<HTMLDivElement>(null);
  const startDrag = useTabDrag(scrollRef, sorted, onMove);

  // Roving tabindex + keyboard navigation (W3C ARIA APG tabs pattern,
  // manual activation). We keep `focusedIndex` internal to the bar so
  // AppShell never needs to know which pill is focused. The state
  // follows the active tab (so the active pill always has tabindex=0
  // until the user explicitly moves focus via arrow keys).
  const pillRefs = React.useRef<Array<HTMLElement | null>>([]);
  const [focusedIndex, setFocusedIndex] = useState<number>(() => {
    const idx = sorted.findIndex((t) => t.active);
    return idx >= 0 ? idx : 0;
  });
  // A change of the tabs brings the roving tabindex back to the active pill (the default focus
  // target after a click or activate). Adjusted while rendering, not in an effect.
  const [syncedTabs, setSyncedTabs] = useState(sorted);
  if (syncedTabs !== sorted) {
    setSyncedTabs(sorted);
    const activeIdx = sorted.findIndex((t) => t.active);
    if (activeIdx >= 0) setFocusedIndex(activeIdx);
  }

  // Keyboard handler: Ctrl/Cmd+Shift+Arrow reorders; plain arrow keys
  // / Home / End move focus through the tablist (roving tabindex).
  // We do NOT preventDefault on Tab / Enter / Space — those keys
  // are left for the browser to handle (Tab leaves the tablist;
  // Enter / Space activates the focused pill naturally).
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // (a) Ctrl/Cmd+Shift+Arrow → reorder within the active group
    //     (PRESERVE existing behavior).
    if (
      onMove &&
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    ) {
      const target = e.target as HTMLElement | null;
      const pill = target?.closest<HTMLElement>('[data-tab-id]');
      if (!pill) return;
      const id = pill.getAttribute('data-tab-id');
      if (!id) return;

      const currentIndex = sorted.findIndex((t) => t.id === id);
      if (currentIndex < 0) return;
      const current = sorted[currentIndex];
      const dir = e.key === 'ArrowLeft' ? -1 : 1;

      // Cross-group move is out of scope (would imply pin/unpin). We
      // clamp to the same group.
      const groupStart = current.pinned ? 0 : sorted.findIndex((t) => !t.pinned);
      const groupEnd = current.pinned
        ? sorted.findIndex((t) => !t.pinned) - 1
        : sorted.length - 1;
      const newIndex = currentIndex + dir;
      if (newIndex < groupStart || newIndex > groupEnd) return;

      e.preventDefault();
      const list = e.currentTarget;
      const slot = pill.closest<HTMLElement>('[data-tab-slot]') ?? undefined;
      slot?.setAttribute('data-dragging', '');
      glide(list, () => flushSync(() => onMove(id, current.pinned ? newIndex : newIndex - groupStart)), slot);
      // Moving the node can drop the focus.
      pill.focus();
      if (announceRef.current) {
        announceRef.current.textContent = `${current.label}, posición ${newIndex + 1} de ${sorted.length}`;
      }
      return;
    }

    // (b) Plain arrow keys / Home / End → roving tabindex focus move.
    //     The starting index is derived from whichever pill currently
    //     has focus (so click-to-focus works), falling back to the
    //     internal focusedIndex state, and finally to the active tab.
    const len = sorted.length;
    if (len === 0) return;
    const navKeys = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'];
    if (!navKeys.includes(e.key)) return;

    e.preventDefault();
    const focusedEl = document.activeElement as HTMLElement | null;
    const focusedPillIdx = pillRefs.current.findIndex(
      (el) => el === focusedEl,
    );
    const currentIdx =
      focusedPillIdx >= 0
        ? focusedPillIdx
        : focusedIndex >= 0 && focusedIndex < len
          ? focusedIndex
          : 0;
    let nextIdx = currentIdx;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (currentIdx - 1 + len) % len;
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (currentIdx + 1) % len;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else {
      // End
      nextIdx = len - 1;
    }
    setFocusedIndex(nextIdx);
    pillRefs.current[nextIdx]?.focus();
  };

  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = React.useCallback(() => {
    if (scrollRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = scrollRef.current;
      setCanScrollLeft(scrollLeft > 0);
      setCanScrollRight(Math.ceil(scrollLeft + clientWidth) < scrollWidth);
    }
  }, []);

  useEffect(() => {
    updateScrollState();
    window.addEventListener('resize', updateScrollState);
    return () => window.removeEventListener('resize', updateScrollState);
  }, [updateScrollState, sorted]);

  const scrollBy = (offset: number) => {
    if (scrollRef.current) {
      scrollRef.current.scrollBy({ left: offset, behavior: 'smooth' });
    }
  };

  if (sorted.length === 0) {
    return (
      <div
        data-testid="workspace-tab-bar-empty"
        className={`h-full flex items-center text-sm text-text-muted ${className ?? ''}`}
      >
        Sin pestañas abiertas.
      </div>
    );
  }

  return (
    <div className={`relative flex items-center h-full w-full overflow-hidden ${className ?? ''}`}>
      {canScrollLeft && (
        <button
          type="button"
          onClick={() => scrollBy(-200)}
          className="absolute left-0 z-10 h-full px-1 bg-gradient-to-r from-surface-workspace via-surface-workspace to-transparent text-text-muted hover:text-primary transition-colors flex items-center justify-start"
          aria-label="Desplazar a la izquierda"
        >
          <ChevronLeft className="w-5 h-5 bg-surface-workspace rounded-full shadow-sm" />
        </button>
      )}

      <div
        ref={scrollRef}
        onScroll={updateScrollState}
        data-testid="workspace-tab-bar"
        role="tablist"
        aria-label="Pestañas"
        onKeyDown={handleKeyDown}
        className="h-full flex items-center gap-3 overflow-x-auto overflow-y-hidden scroll-smooth w-full px-2 scrollbar-hide"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
      {sorted.map((t, idx) => {
        const isJustOpened =
          t.openedFrom === 'launcher' &&
          t.openedAt !== undefined &&
          now - t.openedAt < highlightWindowMs;

        return (
          <div
            key={t.id}
            data-tab-slot={t.id}
            data-pinned={t.pinned || undefined}
            onPointerDown={onMove ? startDrag : undefined}
            onDragStart={(e) => e.preventDefault()}
            className="relative shrink-0 rounded-lg data-[dragging]:z-20 data-[dragging]:bg-surface data-[dragging]:shadow-md"
          >
            <WorkspaceTabPill
              item={t}
              highlight={isJustOpened}
              isFocused={idx === focusedIndex}
              pillRef={(el) => {
                pillRefs.current[idx] = el;
              }}
              onActivate={() => onActivate(t.id)}
              onClose={onClose ? () => onClose(t.id) : undefined}
              onTogglePin={
                onPin && onUnpin
                  ? () => (t.pinned ? onUnpin(t.id) : onPin(t.id))
                  : undefined
              }
            />
          </div>
        );
      })}
      </div>
      <div ref={announceRef} role="status" aria-live="polite" className="sr-only" />

      {canScrollRight && (
        <button
          type="button"
          onClick={() => scrollBy(200)}
          className="absolute right-0 z-10 h-full px-1 bg-gradient-to-l from-surface-workspace via-surface-workspace to-transparent text-text-muted hover:text-primary transition-colors flex items-center justify-end"
          aria-label="Desplazar a la derecha"
        >
          <ChevronRight className="w-5 h-5 bg-surface-workspace rounded-full shadow-sm" />
        </button>
      )}
    </div>
  );
}

interface WorkspaceTabPillProps {
  item: WorkspaceTabItem;
  highlight: boolean;
  /** True when this pill is the focused pill in the bar (roving tabindex). */
  isFocused: boolean;
  /** Stores the rendered tab element (Link or button) into the bar's ref array. */
  pillRef?: (el: HTMLElement | null) => void;
  onActivate: () => void;
  onClose?: () => void;
  onTogglePin?: () => void;
}

function WorkspaceTabPill(props: WorkspaceTabPillProps) {
  const {
    item,
    highlight,
    isFocused,
    pillRef,
    onActivate,
    onClose,
    onTogglePin,
  } = props;
  const { label, href, active, pinned, closeable, otherApp } = item;
  const fullName = otherApp ? `${label}, en ${otherApp.label}` : label;
  const closeLabel = !closeable
    ? 'Esta página no se puede cerrar.'
    : `Cerrar ${label}`;
  const pinLabel = pinned ? `Desfijar ${label}` : `Fijar ${label}`;

  // Underline-style tab. Active tab is plain text with a 3-px
  // `bg-primary-strong` indicator under the label — no filled
  // background. Inactive tabs use muted text and darken on hover.
  // The "just opened from launcher" highlight is applied via
  // `outerClass` (`bg-primary/10`) so the user sees where new tabs
  // landed; it fades via the parent's 1Hz tick.

  // Roving tabindex: only the active OR focused pill is in the tab order.
  // This matches the W3C ARIA APG tabs pattern (manual activation).
  const tabIndex = active || isFocused ? 0 : -1;

  const labelEl = (
    <>
      {pinned && onTogglePin ? (
        <button
          type="button"
          data-tab-control
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onTogglePin();
          }}
          className="shrink-0 relative w-3.5 h-3.5 flex items-center justify-center text-primary group/pin focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
          aria-label={pinLabel} title={pinLabel}
        >
          <Pin className="w-3.5 h-3.5 -rotate-45 absolute transition-opacity group-hover/pin:opacity-0" />
          <PinOff className="w-3.5 h-3.5 absolute opacity-0 transition-opacity group-hover/pin:opacity-100" />
        </button>
      ) : null}
      {pinned ? (
        <span
          role="img"
          aria-label="Fijada"
          data-testid="workspace-tab-pinned-dot"
          className={
            onTogglePin
              ? 'shrink-0 inline-block w-1.5 h-1.5 rounded-full bg-primary-strong ml-1'
              : 'shrink-0 inline-block w-1.5 h-1.5 rounded-full bg-primary-strong'
          }
        />
      ) : null}
      <span className="relative h-full flex items-center min-w-0">
        {otherApp ? (
          <span
            aria-hidden="true"
            data-testid="workspace-tab-other-app"
            className="mr-1.5 flex size-4 shrink-0 items-center justify-center text-xs font-bold text-primary"
          >
            {otherApp.icon ? <AppIcon name={otherApp.icon} size={16} /> : otherApp.label.slice(0, 1).toUpperCase()}
          </span>
        ) : null}
        <span className="truncate">{label}</span>
        {active ? (
          <span
            aria-hidden="true"
            data-testid="workspace-tab-indicator"
            className="pointer-events-none absolute -bottom-[4px] left-0 right-0 h-1 rounded-t-full bg-primary-strong"
          />
        ) : null}
      </span>
    </>
  );

  // Pin/Unpin + Close buttons are siblings of the tab Link/button so we
  // never nest interactive elements (the W3C + a11y fix; previously the
  // close button lived inside the Link). They live in a small wrapper
  // span that dims on group-hover (60% opacity) and returns to full
  // opacity on focus-within (keyboard focus on the pill itself or any
  // sibling button inside). The "always visible at base" semantic is
  // achieved by dropping the previous opacity-0 base class.
  const controlsEl = (
    <span
      data-tab-control
      // Stop here so that the wrapper inherits `group` for hover/focus
      // signaling and keeps the controls laid out together.
      className="ml-1 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
    >
      {onTogglePin && !pinned && (
        <button
          type="button"
          aria-label={pinLabel}
          title={pinLabel}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onTogglePin();
          }}
          className={[
            'inline-flex h-5 w-5 items-center justify-center rounded cursor-pointer',
            'hover:bg-black/10',
          ].join(' ')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 17v5M9 10.76V6h6v4.76l3 5V18H6v-2.24l3-5z"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      {onClose && (
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          disabled={!closeable}
          onClick={(e) => {
            if (!closeable) return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }}
          // Bump hit area on touch (coarse pointer) devices to ~40x40
          // for WCAG 2.5.5 (AAA) tap-target comfort. Desktop keeps the
          // tighter 20x20+padding (28x28 effective) so the bar doesn't
          // bloat when there are 6-10 pills on screen.
          className={[
            'inline-flex items-center justify-center rounded h-5 w-5 p-1',
            'pointer-coarse:h-10 pointer-coarse:w-10 pointer-coarse:p-1.5',
            closeable
              ? 'hover:bg-black/10 cursor-pointer'
              : 'opacity-30 cursor-not-allowed',
          ].join(' ')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M6 6l12 12M18 6L6 18"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </span>
  );

  // ARIA tabs contract: every pill has role="tab", aria-selected,
  // aria-controls="workspace-tab-panel", a stable id matching item.id,
  // and a roving tabindex (0 for the active or focused pill, -1
  // otherwise). The close button is a sibling so we never nest
  // interactive elements.
  const commonAriaProps = {
    role: 'tab' as const,
    id: item.id,
    'aria-selected': active,
    'aria-controls': 'workspace-tab-panel',
    tabIndex,
    'data-tab-id': item.id,
  };

  const outerClass = [
    'group relative inline-flex items-center justify-between h-11 max-w-[220px] min-w-[140px] text-base select-none transition-all duration-150',
    active
      ? 'text-text-main font-semibold'
      : 'text-text-muted font-medium hover:text-text-main',
    highlight ? 'bg-primary/10 transition-colors duration-500 rounded-lg' : '',
  ].join(' ');

  const innerInteractiveClass = [
    'relative flex-1 min-w-0 flex items-center gap-2 h-full pl-4 pr-1 pb-1 no-underline text-inherit',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset rounded-lg',
  ].join(' ');

  if (href) {
    return (
      <span className={outerClass}>
        <Link
          href={href}
          prefetch
          ref={pillRef as React.Ref<HTMLAnchorElement>}
          onClick={onActivate}
          draggable={false}
          className={innerInteractiveClass}
          title={fullName}
          aria-current={active ? 'page' : undefined}
          aria-label={fullName}
          {...commonAriaProps}
        >
          {labelEl}
        </Link>
        <span className="pr-3 flex items-center">{controlsEl}</span>
      </span>
    );
  }

  return (
    <span className={outerClass}>
      <button
        ref={pillRef as React.Ref<HTMLButtonElement>}
        type="button"
        onClick={onActivate}
        className={innerInteractiveClass}
        title={fullName}
        aria-label={fullName}
        aria-current={active ? 'page' : undefined}
        {...commonAriaProps}
      >
        {labelEl}
      </button>
      <span className="pr-3 flex items-center">{controlsEl}</span>
    </span>
  );
}
