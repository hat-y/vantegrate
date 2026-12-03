'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Pin, PinOff, ChevronLeft, ChevronRight } from 'lucide-react';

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
}

export interface WorkspaceTabBarProps {
  tabs: WorkspaceTabItem[];
  onActivate: (id: string) => void;
  onClose?: (id: string) => void;
  onPin?: (id: string) => void;
  onUnpin?: (id: string) => void;
  /**
   * Reorder callback fired when the user drops a tab at a new
   * position via drag and drop, or via Ctrl/Cmd+Shift+Arrow.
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

  // Sizes of each group (pinned vs normal) — used by the drop
  // indicator to know whether a tab is the last in its group.
  const pinnedCount = React.useMemo(
    () => tabs.filter((t) => t.pinned).length,
    [tabs],
  );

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

  // Drag-and-drop state. We track which tab is being dragged and
  // which group it's hovering over; the drop indicator is the visual
  // feedback for the user.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTargetState] = useState<{
    group: 'pinned' | 'normal';
    index: number; // index within that group in the visible order
  } | null>(null);

  const lastDropTargetRef = React.useRef<{
    group: 'pinned' | 'normal';
    index: number;
  } | null>(null);

  const setDropTarget = (target: { group: 'pinned' | 'normal'; index: number } | null) => {
    lastDropTargetRef.current = target;
    setDropTargetState(target);
  };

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
  // Sync focusedIndex with the active tab when the parent tells us the
  // active tab has changed (click / activate). This keeps the roving
  // tabindex on the active pill as the default focus target.
  useEffect(() => {
    const activeIdx = sorted.findIndex((t) => t.active);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs local focus state with the parent-driven `active` flag on each `tabs` update
    if (activeIdx >= 0) setFocusedIndex(activeIdx);
  }, [sorted]);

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
      onMove(id, current.pinned ? newIndex : newIndex - groupStart);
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

  const scrollRef = React.useRef<HTMLDivElement>(null);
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
        onDragOver={(e) => {
          if (!onMove || !draggingId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          if (!onMove || !draggingId) return;
          e.preventDefault();
          const target = dropTarget || lastDropTargetRef.current;
          if (target) {
            const dragTab = tabs.find((t) => t.id === draggingId);
            if (dragTab && (dragTab.pinned ? 'pinned' : 'normal') === target.group) {
              onMove(draggingId, target.index);
            }
          }
          setDraggingId(null);
          setDropTarget(null);
        }}
        className="h-full flex items-center gap-1.5 overflow-x-auto overflow-y-hidden scroll-smooth w-full px-2 scrollbar-hide"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
      {sorted.map((t, idx) => {
        const isPinned = t.pinned;
        const group: 'pinned' | 'normal' = isPinned ? 'pinned' : 'normal';
        // Compute this tab's position within its group (for drop calc).
        const groupIndex = sorted
          .slice(0, idx + 1)
          .filter((x) => (x.pinned ? 'pinned' : 'normal') === group).length - 1;
        const groupSize = group === 'pinned' ? pinnedCount : tabs.length - pinnedCount;
        // Drop zone: render ONE indicator at a time. When the drop
        // position falls BETWEEN two tabs, only the next tab shows
        // its `showDropBefore` indicator. Only the very last tab in
        // the group shows `showDropAfter` (so a drop at the end has
        // a visible target). This avoids the bug where both the
        // trailing edge of tab A AND the leading edge of tab B
        // would render an indicator at the same insertion point.
        const isLastInGroup = groupIndex === groupSize - 1;
        const showDropBefore =
          dropTarget?.group === group &&
          dropTarget.index === groupIndex;
        const showDropAfter =
          dropTarget?.group === group &&
          dropTarget.index === groupIndex + 1 &&
          isLastInGroup;
        const isJustOpened =
          t.openedFrom === 'launcher' &&
          t.openedAt !== undefined &&
          now - t.openedAt < highlightWindowMs;

        return (
          <React.Fragment key={t.id}>
            <DropIndicator active={showDropBefore} />
            <div
              className={[
                'shrink-0 transition-all duration-200 ease-out',
                draggingId === t.id ? 'opacity-30 scale-95' : 'opacity-100 scale-100',
              ].join(' ')}
            >
              <WorkspaceTabPill
                item={t}
                highlight={isJustOpened}
                canDrag={onMove !== undefined}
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
                onDragStart={() => {
                  setDraggingId(t.id);
                  setDropTarget(null);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDropTarget(null);
                }}
                onDragOver={(e) => {
                  if (!onMove) return;
                  if (draggingId === null) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  // Decide before/after based on cursor X vs midpoint.
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  const midX = rect.left + rect.width / 2;
                  const after = e.clientX > midX;
                  setDropTarget({
                    group,
                    index: after ? groupIndex + 1 : groupIndex,
                  });
                }}
                onContainerDragLeave={() => {
                  // Do not aggressively clear ref so drop can complete if cursor is near boundary
                }}
              />
            </div>
            {isLastInGroup && <DropIndicator active={showDropAfter} />}
          </React.Fragment>
        );
      })}
      </div>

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

/**
 * Vertical 1px primary bar shown between two tabs to indicate
 * "the drop will land here". Width 3px so it's tappable visually
 * without taking real estate.
 */
function DropIndicator({ active }: { active: boolean }): React.ReactElement {
  return (
    <div
      aria-hidden="true"
      data-testid="workspace-tab-drop-indicator"
      className={`shrink-0 self-stretch my-1 transition-all duration-200 ease-out ${
        active ? 'w-1 bg-primary opacity-100 mx-1 rounded-full' : 'w-0 opacity-0'
      }`}
    />
  );
}

interface WorkspaceTabPillProps {
  item: WorkspaceTabItem;
  highlight: boolean;
  canDrag: boolean;
  /** True when this pill is the focused pill in the bar (roving tabindex). */
  isFocused: boolean;
  /** Stores the rendered tab element (Link or button) into the bar's ref array. */
  pillRef?: (el: HTMLElement | null) => void;
  onActivate: () => void;
  onClose?: () => void;
  onTogglePin?: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onDragOver?: (e: React.DragEvent<HTMLElement>) => void;
  onContainerDragLeave?: () => void;
}

function WorkspaceTabPill(props: WorkspaceTabPillProps) {
  const {
    item,
    highlight,
    canDrag,
    isFocused,
    pillRef,
    onActivate,
    onClose,
    onTogglePin,
    onDragStart,
    onDragEnd,
    onDragOver,
  } = props;
  const { label, href, active, pinned, closeable, id } = item;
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
      {pinned && id !== 'pinned-dashboard' && onTogglePin ? (
        <button
          type="button"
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
      {pinned && id !== 'pinned-dashboard' ? (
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
      // Stop here so that the wrapper inherits `group` for hover/focus
      // signaling and keeps the controls laid out together.
      className="ml-1 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
    >
      {onTogglePin && !pinned && id !== 'pinned-dashboard' && (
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

  // The draggable attribute and handlers attach to whichever element
  // we render (link or button). For non-draggable pills (Dashboard,
  // or when onMove is not provided) we just don't set the attribute.
  const dragProps = canDrag
    ? {
        draggable: true as const,
        onDragStart: (e: React.DragEvent<HTMLElement>) => {
          // Use the tab id as the data payload so the drop handler
          // can also read it defensively (we already pass it via
          // closures, but dataTransfer makes the contract explicit).
          e.dataTransfer.setData('text/plain', id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStart?.();
        },
        onDragEnd: () => onDragEnd?.(),
        onDragOver: (e: React.DragEvent<HTMLElement>) => onDragOver?.(e),
      }
    : {};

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
      <span className={outerClass} {...dragProps}>
        <Link
          href={href}
          prefetch
          ref={pillRef as React.Ref<HTMLAnchorElement>}
          onClick={onActivate}
          className={innerInteractiveClass}
          title={label}
          aria-current={active ? 'page' : undefined}
          aria-label={label}
          {...commonAriaProps}
        >
          {labelEl}
        </Link>
        <span className="pr-3 flex items-center">{controlsEl}</span>
      </span>
    );
  }

  return (
    <span className={outerClass} {...dragProps}>
      <button
        ref={pillRef as React.Ref<HTMLButtonElement>}
        type="button"
        onClick={onActivate}
        className={innerInteractiveClass}
        title={label}
        aria-current={active ? 'page' : undefined}
        {...commonAriaProps}
      >
        {labelEl}
      </button>
      <span className="pr-3 flex items-center">{controlsEl}</span>
    </span>
  );
}
