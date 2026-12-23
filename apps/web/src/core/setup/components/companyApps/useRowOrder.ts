'use client';

import React, { useLayoutEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, Eye, Pencil } from 'lucide-react';
import type { SetupRowMenuItem } from '../ui';

function moved(slugs: readonly string[], from: number, to: number): string[] {
  const next = [...slugs];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * Order of the rows of a table, by dragging them or from their «···». `slugs` is the whole list, hidden
 * ones included, and `locked` says the table shows only part of it (or in another order).
 */
export function useRowOrder({
  slugs,
  busy,
  locked = false,
  reorder,
}: {
  slugs: readonly string[];
  busy: boolean;
  locked?: boolean;
  /** Resolves `false` when the new order was not saved. */
  reorder: (next: string[], slug: string) => Promise<boolean>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragged = useRef<string | null>(null);
  const refocus = useRef<string | null>(null);
  const order = slugs.join();

  // Moving a row takes the focus off its «···»: give it back once the new order is on screen.
  useLayoutEffect(() => {
    const slug = refocus.current;
    if (!slug) return;
    refocus.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !containerRef.current?.contains(active)) return;
    containerRef.current?.querySelector<HTMLElement>(`[data-row="${slug}"] [aria-haspopup="menu"]`)?.focus();
  }, [order]);

  const move = async (slug: string, to: number) => {
    const from = slugs.indexOf(slug);
    if (busy || locked || from < 0 || to < 0 || to >= slugs.length || from === to) return;
    refocus.current = slug;
    if (!(await reorder(moved(slugs, from, to), slug))) refocus.current = null;
  };

  const rowProps = (slug: string) => ({
    'data-row': slug,
    draggable: !locked && !busy,
    onDragStart: (event: React.DragEvent) => {
      dragged.current = slug;
      event.dataTransfer.effectAllowed = 'move';
      // Firefox starts no drag without data.
      event.dataTransfer.setData('text/plain', slug);
    },
    onDragOver: (event: React.DragEvent) => {
      if (dragged.current) event.preventDefault();
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      const from = dragged.current;
      dragged.current = null;
      if (from) void move(from, slugs.indexOf(slug));
    },
    onDragEnd: () => {
      dragged.current = null;
    },
  });

  const menu = (slug: string, on: { rename: () => void; show?: () => void }): SetupRowMenuItem[] => {
    const at = slugs.indexOf(slug);
    const title = locked ? 'Quitá la búsqueda, el filtro y el orden para mover.' : undefined;
    return [
      { label: 'Cambiar nombre', icon: Pencil, disabled: busy, onSelect: on.rename },
      { label: 'Subir', icon: ArrowUp, title, disabled: busy || locked || at === 0, onSelect: () => void move(slug, at - 1) },
      { label: 'Bajar', icon: ArrowDown, title, disabled: busy || locked || at === slugs.length - 1, onSelect: () => void move(slug, at + 1) },
      ...(on.show ? [{ label: 'Mostrar', icon: Eye, disabled: busy, onSelect: on.show }] : []),
    ];
  };

  return { containerRef, rowProps, menu };
}
