'use client';

// ---------------------------------------------------------------------------
// StatusPath — Vantegrate OS stage path for ordered picklists.
//
// Inspired by Salesforce Path: click selects a stage (pending); an action bar
// confirms with "Marcar como estado actual" before calling onSelect. Styled for
// the console: warm workspace paper, navy primary, Outfit labels — not Lightning
// chevron clip-paths.
// ---------------------------------------------------------------------------

import { useEffect, useId, useState } from 'react';

export interface StatusPathOption {
  value: string;
  label: string;
}

export interface StatusPathProps {
  options: StatusPathOption[];
  value: string;
  /** When set, stages are selectable; commit happens via the action bar. */
  onSelect?: (next: string) => void;
  disabled?: boolean;
  className?: string;
}

const TERMINAL_NEGATIVE = new Set([
  'cancelado',
  'cancelled',
  'canceled',
  'closed lost',
  'perdido',
]);

function isTerminalNegative(value: string): boolean {
  return TERMINAL_NEGATIVE.has(value.trim().toLowerCase());
}

export default function StatusPath({
  options,
  value,
  onSelect,
  disabled = false,
  className,
}: StatusPathProps) {
  const current = String(value ?? '');
  const currentLower = current.toLowerCase();
  const interactive = Boolean(onSelect) && !disabled;
  const currentIndex = options.findIndex(
    (o) => o.value.toLowerCase() === currentLower,
  );
  const cancelled = isTerminalNegative(current);
  const actionId = useId();

  // The selection is tagged with the value it was made for, so it is
  // discarded (derived, no effect) as soon as `value` changes.
  const [selection, setSelection] = useState<{
    forValue: string;
    option: string;
  } | null>(null);
  const pending =
    selection && selection.forValue === current ? selection.option : null;
  const setPending = (next: string | null) =>
    setSelection(next === null ? null : { forValue: current, option: next });

  useEffect(() => {
    if (!pending) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setPending(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending]);

  if (options.length === 0) return null;

  const pendingOption = pending
    ? options.find((o) => o.value === pending)
    : undefined;
  const showActionBar = interactive && pendingOption != null;

  return (
    <div
      className={['w-full min-w-0', className ?? ''].filter(Boolean).join(' ')}
      data-testid="status-path"
      role="list"
      aria-label="Estado"
    >
      <div className="-mx-1 overflow-x-auto overscroll-x-contain px-1 pb-0.5 [scrollbar-width:thin]">
        <ol className="flex w-max min-w-full flex-nowrap items-center gap-y-0 sm:flex-wrap sm:w-full sm:gap-y-2">
          {options.map((opt, index) => {
            const isCurrent = opt.value.toLowerCase() === currentLower;
            const isPending = pending != null && opt.value === pending;
            const isComplete =
              !cancelled && currentIndex >= 0 && index < currentIndex;
            const isDanger = isCurrent && cancelled && !isPending;

            const segment = [
              'relative inline-flex items-center justify-center min-h-8 sm:min-h-9 px-2.5 sm:px-3.5 py-1 sm:py-1.5',
              'rounded-lg border text-[11px] sm:text-xs font-semibold tracking-wide font-display whitespace-nowrap select-none',
              'transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out',
              'touch-manipulation will-change-transform',
              isPending
                ? 'bg-primary-soft text-primary border-primary ring-2 ring-primary/35 shadow-sm scale-[1.03] z-[1]'
                : isDanger
                  ? 'bg-status-danger-soft text-status-danger border-status-danger/30'
                  : isCurrent
                    ? 'bg-primary text-white border-primary shadow-sm'
                    : isComplete
                      ? 'bg-primary-soft text-primary border-primary/25'
                      : 'bg-surface text-text-muted border-border-subtle',
              interactive && !isCurrent
                ? [
                    'cursor-pointer',
                    'hover:border-primary/50 hover:text-primary hover:bg-primary-soft/70',
                    'active:scale-[0.96] active:brightness-[0.97]',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2',
                  ].join(' ')
                : interactive && isCurrent
                  ? 'cursor-default'
                  : 'cursor-default',
            ].join(' ');

            const Tag = interactive ? 'button' : 'span';

            return (
              <li key={opt.value} role="listitem" className="flex items-center shrink-0">
                <Tag
                  type={interactive ? 'button' : undefined}
                  className={segment}
                  aria-current={isCurrent && !isPending ? 'step' : undefined}
                  aria-pressed={interactive ? isPending : undefined}
                  disabled={interactive ? disabled || isCurrent : undefined}
                  onClick={
                    interactive
                      ? () => {
                          if (isCurrent) return;
                          setPending(pending === opt.value ? null : opt.value);
                        }
                      : undefined
                  }
                  data-testid={`status-path-step-${opt.value}`}
                  data-state={
                    isPending
                      ? 'pending'
                      : isCurrent
                        ? 'current'
                        : isComplete
                          ? 'complete'
                          : 'upcoming'
                  }
                >
                  {isComplete && !isCurrent && !isPending ? (
                    <svg
                      className="mr-1 sm:mr-1.5 h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0 text-primary"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle cx="8" cy="8" r="7" className="fill-primary" />
                      <path
                        d="M4.5 8.2l2.2 2.2 4.8-4.8"
                        stroke="white"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : null}
                  {opt.label}
                </Tag>
                {index < options.length - 1 ? (
                  <span
                    className={[
                      'mx-1 sm:mx-1.5 h-px w-3 sm:w-6 flex-shrink-0',
                      isComplete || (isCurrent && !cancelled)
                        ? 'bg-primary/40'
                        : 'bg-border-subtle',
                    ].join(' ')}
                    aria-hidden="true"
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>

      {showActionBar && pendingOption ? (
        <div
          className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/20 bg-primary-soft/50 px-3 py-2.5"
          data-testid="status-path-actions"
          role="group"
          aria-labelledby={actionId}
        >
          <p
            id={actionId}
            className="mr-auto text-xs text-text-muted font-medium"
          >
            Seleccionado:{' '}
            <span className="text-text-main font-semibold">
              {pendingOption.label}
            </span>
          </p>
          <button
            type="button"
            className="min-h-8 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle text-text-main bg-surface hover:bg-surface-alt transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            onClick={() => setPending(null)}
            disabled={disabled}
            data-testid="status-path-cancel"
          >
            Cancelar
          </button>
          <button
            type="button"
            className="min-h-8 px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:bg-primary/90 transition-colors disabled:opacity-50 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
            onClick={() => {
              const next = pending;
              if (!next || !onSelect) return;
              setPending(null);
              onSelect(next);
            }}
            disabled={disabled}
            data-testid="status-path-confirm"
          >
            Marcar como estado actual
          </button>
        </div>
      ) : null}

      {cancelled && !showActionBar ? (
        <p className="mt-2 text-[11px] text-status-danger font-medium">
          Cancelado — sin pasos siguientes.
        </p>
      ) : null}
    </div>
  );
}
