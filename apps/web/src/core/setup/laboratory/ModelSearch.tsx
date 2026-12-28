'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { VantiosModelDto } from '@vantegrate/api-types';
import { fold } from '@/core/modules/arconte/lib/format';
import { setupInput } from '@/core/setup/components/ui';

export type ModelChoice = {
  id: string;
  name: string;
  price?: string;
  /** Says it is the one in use. */
  mark?: string;
};

export function modelChoice(id: string, models: VantiosModelDto[], mark?: string): ModelChoice {
  const m = models.find((one) => one.id === id);
  return {
    id,
    name: m?.name ?? id,
    price: m ? `${m.inputPriceDisplay} / ${m.outputPriceDisplay.replace('US$ ', '')} por millón` : undefined,
    mark,
  };
}

const shown = (c: ModelChoice) => (c.mark ? `${c.name}, ${c.mark[0].toLowerCase()}${c.mark.slice(1)}` : c.name);

/** The id carries the provider, as in «openai/gpt-mini». */
const matches = (c: ModelChoice, query: string) => {
  const text = fold(`${c.name} ${c.id}`);
  return fold(query).split(/\s+/).every((word) => text.includes(word));
};

/**
 * A model chosen by typing part of its name or provider. The list is in the flow of the page, so a
 * window never cuts it nor hides it behind the keyboard of a phone.
 */
export function ModelSearch({
  value,
  choices,
  onChange,
  disabled,
  ...aria
}: {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  value: string;
  choices: ModelChoice[];
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const listId = useId();
  const underId = useId();
  /** The focus left without a pick: the field says the chosen one again. */
  const [left, setLeft] = useState(false);
  /** The field is too narrow for the chosen name. */
  const [cut, setCut] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  /** `null` while closed; `query` is `null` until something is typed. */
  const [open, setOpen] = useState<{ query: string | null; at: number } | null>(null);
  const chosen = choices.find((c) => c.id === value);
  const found = !open ? [] : open.query?.trim() ? choices.filter((c) => matches(c, open.query!)) : choices;
  const at = Math.min(open?.at ?? 0, found.length - 1);

  const under = chosen ? [cut ? shown(chosen) : null, chosen.price].filter(Boolean).join(' · ') : '';
  const says = !open || left ? value : null;
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || says === null) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, [says, chosen?.name]);

  // A press elsewhere, and not the focus leaving: closing before the press lands would move its target.
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener('click', away, true);
    return () => document.removeEventListener('click', away, true);
  }, [open]);

  // Back to the chosen name: selected, so that typing replaces it.
  useLayoutEffect(() => {
    if (!open && document.activeElement === field.current) field.current?.select();
  }, [open, value]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${at}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, at, listId]);

  // Near the bottom of a page or a window the list opens out of sight: brought whole into it.
  const opened = !!open;
  useEffect(() => {
    if (opened) list.current?.scrollIntoView?.({ block: 'nearest' });
  }, [opened]);

  const show = () =>
    setOpen((now) => now ?? { query: null, at: Math.max(0, choices.findIndex((c) => c.id === value)) });
  const pick = (id: string) => {
    setOpen(null);
    if (id !== value) onChange(id);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return show();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (found.length > 0) setOpen({ ...open, at: (at + step + found.length) % found.length });
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      event.stopPropagation();
      if (found[at]) pick(found[at].id);
    } else if (event.key === 'Escape' && open) {
      // Prevented: the window around it stays open.
      event.preventDefault();
      setOpen(null);
    } else if (event.key === 'Tab') {
      setOpen(null);
    }
  };

  return (
    <div ref={root} className="min-w-0">
      <input
        ref={field}
        {...aria}
        aria-describedby={[aria['aria-describedby'], under ? underId : null].filter(Boolean).join(' ') || undefined}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!open}
        aria-controls={listId}
        aria-activedescendant={open && found.length > 0 ? `${listId}-${at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Buscar un modelo"
        className={setupInput}
        value={(left ? null : open?.query) ?? (chosen ? shown(chosen) : '')}
        disabled={disabled}
        onClick={(event) => {
          // Selected, so that typing replaces the name instead of adding to it.
          event.currentTarget.select();
          show();
        }}
        onFocus={(event) => {
          setLeft(false);
          event.currentTarget.select();
        }}
        // Only the text changes: closing here would move what is being pressed.
        onBlur={() => setLeft(true)}
        onChange={(event) => {
          setLeft(false);
          setOpen({ query: event.target.value, at: 0 });
        }}
        onKeyDown={onKeyDown}
      />
      {under ? (
        <p id={underId} className="mt-1 text-xs tabular-nums text-text-muted [overflow-wrap:anywhere]">
          {under}
        </p>
      ) : null}
      {open ? (
        <>
          <ul
            ref={list}
            hidden={found.length === 0}
            id={listId}
            role="listbox"
            aria-label="Modelos"
            className="mt-1 max-h-60 scroll-mb-24 overflow-y-auto overscroll-contain rounded-lg border border-border-subtle bg-surface"
          >
            {found.map((c, index) => (
              <li
                key={c.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === at}
                // The focus stays in the field.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(c.id)}
                className={`flex min-h-11 cursor-pointer flex-col justify-center px-3 py-1 text-sm hover:bg-surface-alt ${
                  index === at ? 'bg-surface-alt' : ''
                }`}
              >
                <span className="flex flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">
                  <span className={c.id === value ? 'font-semibold text-primary' : 'text-text-main'}>{c.name}</span>
                  {c.mark ? <span className="text-xs font-semibold text-text-main">{c.mark}</span> : null}
                </span>
                {c.price ? <span className="text-xs tabular-nums text-text-muted">{c.price}</span> : null}
              </li>
            ))}
          </ul>
          {found.length === 0 ? (
            <p role="status" className="px-3 py-2 text-sm text-text-muted">
              No hay ningún modelo con ese texto.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
