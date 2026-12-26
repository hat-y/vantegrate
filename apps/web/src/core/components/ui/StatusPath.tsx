'use client';

// ---------------------------------------------------------------------------
// StatusPath — Vantegrate OS stage path for ordered picklists.
//
// Arrow segments; click selects a stage (pending) and an action bar confirms
// with "Marcar como estado actual" before calling onSelect. In a narrow
// container: the name of the current step over thin segments, each still a
// 44px target. A terminal value (cancelled, voided, lost) is not a step of the
// road: read only, one red segment takes the place of the path; editable, the
// red segment sits beside the steps and the terminal options after them.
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

const ON_OFF = new Set(['activo', 'inactivo', 'active', 'inactive']);

const TERMINAL_NEGATIVE = new Set([
  'cancelado',
  'cancelled',
  'canceled',
  'voided',
  'anulado',
  'closed lost',
  'perdido',
]);

function isTerminalNegative(value: string): boolean {
  return TERMINAL_NEGATIVE.has(value.trim().toLowerCase());
}

/** The arrow shape of a segment from 640px of container. */
function arrow(index: number): string {
  return index === 0
    ? '@min-[640px]:rounded-l-lg @min-[640px]:[clip-path:polygon(0_0,calc(100%-10px)_0,100%_50%,calc(100%-10px)_100%,0_100%)]'
    : '@min-[640px]:[clip-path:polygon(0_0,calc(100%-10px)_0,100%_50%,calc(100%-10px)_100%,0_100%,10px_50%)]';
}

/** Active or not is no road: a path would say «Activo» is half of something. */
export function isToggleState(options: ReadonlyArray<StatusPathOption>): boolean {
  return options.length > 0 && options.every((o) => ON_OFF.has(o.value.toLowerCase()));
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
  const steps = options.filter((o) => !isTerminalNegative(o.value));
  const currentIndex = steps.findIndex((o) => o.value.toLowerCase() === currentLower);
  const terminal = isTerminalNegative(current);
  // Where an editable path can leave the road to.
  const exits = interactive
    ? options.filter((o) => isTerminalNegative(o.value) && o.value.toLowerCase() !== currentLower)
    : [];
  const actionId = useId();
  const toggled = !terminal && isToggleState(steps);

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
    ? [...steps, ...exits].find((o) => o.value === pending)
    : undefined;
  const showActionBar = interactive && pendingOption != null;
  const currentLabel = options.find((o) => o.value.toLowerCase() === currentLower)?.label;

  const toggle = (next: string) => setPending(pending === next ? null : next);
  const terminalSegment = (suffix: string) => (
    <span
      className="flex min-h-9 w-full items-center justify-center rounded-lg bg-status-danger px-4 py-2 text-center font-display text-xs font-semibold text-white"
      aria-current="step"
      data-testid={`status-path-step-${current}`}
      data-state="current"
    >
      {currentLabel ?? current}
      {suffix}
    </span>
  );

  if (terminal && !interactive) {
    return (
      <div
        className={['w-full min-w-0', className ?? ''].filter(Boolean).join(' ')}
        data-testid="status-path"
        role="list"
        aria-label="Estado"
      >
        <div role="listitem">
          {terminalSegment(' — sin pasos siguientes')}
        </div>
      </div>
    );
  }

  return (
    <div
      className={['@container w-full min-w-0', className ?? ''].filter(Boolean).join(' ')}
      data-testid="status-path"
      role="list"
      aria-label="Estado"
    >
      {toggled ? (
        <div role="listitem" className="flex flex-wrap items-center justify-between gap-2 @min-[640px]:hidden" data-testid="status-toggle">
          <span className="text-sm font-semibold text-text-main">{currentLabel ?? '—'}</span>
          {interactive
            ? steps
                .filter((o) => o.value.toLowerCase() !== currentLower)
                .map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={pending === o.value}
                    className="min-h-11 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-semibold text-text-main hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                    onClick={() => toggle(o.value)}
                  >
                    {`Cambiar a ${o.label}`}
                  </button>
                ))
            : null}
        </div>
      ) : null}
      {currentIndex >= 0 && !toggled ? (
        <p className="text-sm font-semibold text-text-main @min-[640px]:hidden" aria-hidden="true">
          {currentLabel}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 @min-[640px]:flex-row @min-[640px]:items-center @min-[640px]:gap-3">
        {terminal ? <div role="listitem">{terminalSegment('')}</div> : null}
        <ol
          aria-label="Pasos"
          className={[
            toggled ? 'hidden @min-[640px]:flex' : 'flex',
            'w-full items-center gap-0.5 @min-[640px]:my-0 @min-[640px]:w-auto @min-[640px]:flex-1 @min-[640px]:flex-wrap @min-[640px]:gap-x-0 @min-[640px]:gap-y-1',
            // 8px from the name to the bar: a 44px button already holds 18px above its bar.
            currentIndex < 0 ? '' : !interactive ? 'mt-2' : exits.length ? '-mt-2.5' : '-my-2.5',
          ].join(' ')}
        >
          {steps.map((opt, index) => {
            const isCurrent = index === currentIndex;
            const isPending = pending != null && opt.value === pending;
            const isComplete = currentIndex >= 0 && index < currentIndex;
            const Tag = interactive ? 'button' : 'span';

            // The bar is its own layer, so the clip never cuts the focus outline of the button.
            const bar = isPending
              ? 'bg-primary-soft shadow-[inset_0_0_0_2px_var(--color-primary)]'
              : isCurrent
                ? 'bg-primary'
                : isComplete
                  ? 'bg-primary/40 @min-[640px]:bg-primary-soft'
                  : 'bg-border-subtle @min-[640px]:bg-surface-alt';
            const text = isPending
              ? 'text-primary'
              : isCurrent
                ? 'text-white'
                : isComplete
                  ? 'text-primary'
                  : 'text-text-muted';

            return (
              <li
                key={opt.value}
                role="listitem"
                className="flex min-w-0 flex-1 @min-[640px]:-mr-1.5 @min-[640px]:min-w-max @min-[640px]:last:mr-0"
              >
                <Tag
                  type={interactive ? 'button' : undefined}
                  className={[
                    'relative isolate flex w-full select-none items-center justify-center gap-1.5 whitespace-nowrap font-display text-xs font-semibold @min-[640px]:min-h-9 @min-[640px]:px-4',
                    interactive
                      ? 'min-h-11 touch-manipulation focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary'
                      : 'min-h-2',
                    interactive && !isCurrent ? 'cursor-pointer hover:underline' : 'cursor-default',
                    text,
                  ].join(' ')}
                  aria-current={isCurrent && !isPending ? 'step' : undefined}
                  aria-pressed={interactive ? isPending : undefined}
                  disabled={interactive ? isCurrent : undefined}
                  onClick={
                    interactive
                      ? () => {
                          if (!isCurrent) toggle(opt.value);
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
                  <span
                    aria-hidden="true"
                    className={[
                      'absolute inset-x-0 top-1/2 -z-10 h-2 -translate-y-1/2 @min-[640px]:inset-y-0 @min-[640px]:h-auto @min-[640px]:translate-y-0',
                      arrow(index),
                      bar,
                    ].join(' ')}
                  />
                  {isComplete && !isPending ? (
                    <svg
                      className="hidden size-3 shrink-0 @min-[640px]:block"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={3}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5 9-10" />
                    </svg>
                  ) : null}
                  <span className="sr-only @min-[640px]:not-sr-only">{opt.label}</span>
                </Tag>
              </li>
            );
          })}
        </ol>
        {exits.length > 0 ? (
          <ul aria-label="Otros estados" className="flex flex-wrap gap-2">
            {exits.map((opt) => {
              const isPending = opt.value === pending;
              return (
                <li key={opt.value} role="listitem">
                  <button
                    type="button"
                    className={[
                      'min-h-11 touch-manipulation whitespace-nowrap rounded-lg border px-3 font-display text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary @min-[640px]:min-h-9',
                      isPending
                        ? 'border-primary bg-primary-soft text-primary'
                        : 'border-border-subtle bg-surface text-text-muted hover:border-status-danger hover:text-status-danger',
                    ].join(' ')}
                    aria-pressed={isPending}
                    onClick={() => toggle(opt.value)}
                    data-testid={`status-path-step-${opt.value}`}
                    data-state={isPending ? 'pending' : 'upcoming'}
                  >
                    {opt.label}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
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
            className="min-h-11 sm:min-h-9 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle text-text-main bg-surface hover:bg-surface-alt transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            onClick={() => setPending(null)}
            disabled={disabled}
            data-testid="status-path-cancel"
          >
            Cancelar
          </button>
          <button
            type="button"
            className="min-h-11 sm:min-h-9 px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:bg-primary/90 transition-colors disabled:opacity-50 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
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
    </div>
  );
}
