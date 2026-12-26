'use client';

/**
 * The states of a list as boxes, one with its dot and count, the chosen one in solid navy. On a
 * phone it is one row that scrolls inside the card, with a shade where there is more. The Mesa de
 * entrada and the lists of Sellium use this one, so they cannot drift apart.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';

export interface StateFilter {
  key: string;
  label: string;
  /** The background class of its dot. */
  dot?: string;
  count: ReactNode;
  current: boolean;
  /** A state that is a place to go; without it, a button that calls `onSelect`. */
  href?: string;
  /** A rule before it: what follows is not one more state. */
  separated?: boolean;
}

const BOX =
  'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1';

export default function StateFilters<K extends string>({
  items,
  onSelect,
  loaded = true,
}: {
  items: ReadonlyArray<StateFilter & { key: K }>;
  onSelect?: (key: K) => void;
  /** The counts arrived: their width moves the boxes. */
  loaded?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const chosenState = items.find((i) => i.current)?.key;
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  useEffect(() => {
    const el = ref.current;
    const chosen = el?.querySelector('[data-current="true"]');
    if (!el || !chosen) return;
    const row = el.getBoundingClientRect();
    const box = chosen.getBoundingClientRect();
    // Only the row moves: scrollIntoView would move the page too.
    if (box.left < row.left) el.scrollLeft -= row.left - box.left + 32;
    else if (box.right > row.right) el.scrollLeft += box.right - row.right + 32;
    measure();
  }, [chosenState, loaded, measure]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div className="relative min-w-0 border-b border-border-subtle">
      {more.left ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-gradient-to-r from-deep-navy/10 to-transparent"
        />
      ) : null}
      {more.right ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-deep-navy/12 to-transparent"
        />
      ) : null}
      <nav
        ref={ref}
        onScroll={measure}
        aria-label="Estados"
        className="flex items-center gap-2 overflow-x-auto overscroll-x-contain px-4 py-2.5 @max-[639px]/workspace:px-3 @min-[640px]/workspace:flex-wrap"
      >
        {items.map((item) => {
          const className = [
            BOX,
            item.current
              ? 'border-primary bg-primary text-surface'
              : 'border-border-subtle bg-surface hover:border-primary/40',
          ].join(' ');
          const content = (
            <>
              {item.dot ? (
                <span
                  aria-hidden="true"
                  className={['size-2 rounded-full', item.dot, item.current ? 'ring-2 ring-surface' : ''].join(' ')}
                />
              ) : null}
              <span>{item.label}</span>
              {item.href ? ' ' : null}
              <span className={['tabular-nums', item.current ? 'text-surface' : 'text-text-muted'].join(' ')}>
                {item.count}
              </span>
            </>
          );
          return (
            <span key={item.key} className="contents">
              {item.separated ? (
                <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border-subtle" />
              ) : null}
              {item.href ? (
                <Link
                  href={item.href}
                  scroll={false}
                  aria-current={item.current ? 'true' : undefined}
                  data-current={item.current}
                  className={className}
                >
                  {content}
                </Link>
              ) : (
                <button
                  type="button"
                  aria-pressed={item.current}
                  data-current={item.current}
                  onClick={() => onSelect?.(item.key)}
                  className={className}
                >
                  {content}
                </button>
              )}
            </span>
          );
        })}
      </nav>
    </div>
  );
}
