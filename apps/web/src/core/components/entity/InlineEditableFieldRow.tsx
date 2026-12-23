'use client';

// ---------------------------------------------------------------------------
// InlineEditableFieldRow — Salesforce-style single-field edit on detail.
//
// State machine: view | editing | saving | error.
// Keeps edit UI local; full multi-field forms stay in the modal path.
// Cancel paths (no server call): Escape, Cancelar, blur/click outside.
// ---------------------------------------------------------------------------

import { userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { Pencil } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import FieldView from './FieldView';
import FieldRenderer from './FieldRenderer';
import { inlinePatchRecordAction } from './InlineEdit.actions';
import InlinePopover from './InlineEditableFieldRow.popover';

export type InlineEditMode = 'view' | 'editing' | 'saving' | 'error';

export interface InlineEditableFieldRowProps {
  field: FieldDefinition;
  value: unknown;
  recordId: string;
  apiName: string;
  lookupOptions?: Array<{ value: string; label: string }>;
  onSaved: (nextValue: unknown) => void;
  onError?: (code: string, message: string) => void;
  disabled?: boolean;
  /** What the record's amounts are in. */
  currency?: string;
  testId?: string;
}

function needsPopover(kind: FieldDefinition['kind']): boolean {
  return kind === 'array' || kind === 'image';
}

export default function InlineEditableFieldRow({
  field,
  value,
  recordId,
  apiName,
  lookupOptions,
  onSaved,
  onError,
  disabled = false,
  testId,
  currency,
}: InlineEditableFieldRowProps): ReactElement {
  const [mode, setMode] = useState<InlineEditMode>('view');
  // Draft edit, tagged with the prop value it started from: when `value`
  // changes (e.g. after a refresh) the draft is discarded without an effect.
  const [draft, setDraft] = useState<{ source: unknown; value: unknown } | null>(
    null,
  );
  const localValue =
    draft && Object.is(draft.source, value) ? draft.value : value;
  const setLocalValue = useCallback(
    (next: unknown) => setDraft({ source: value, value: next }),
    [value],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ value: string; label: string } | null>(null);
  // What a screen reader hears after a save.
  const [announce, setAnnounce] = useState('');
  const [, startTransition] = useTransition();
  const cellRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const popoverKind = needsPopover(field.kind);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cancel = useCallback(() => {
    setDraft(null);
    setErrorMessage(null);
    setMode('view');
  }, []);

  // Click outside cancels inline edit (popover has its own listener).
  useEffect(() => {
    if (mode !== 'editing' || popoverKind) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!cellRef.current) return;
      if (cellRef.current.contains(event.target as Node)) return;
      // A lookup's options are portaled to <body>: choosing one is not a click outside.
      if ((event.target as Element).closest?.('[role="listbox"]')) return;
      cancel();
    };

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [mode, popoverKind, cancel]);

  const commit = useCallback(() => {
    setMode('saving');
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof inlinePatchRecordAction>>;
      try {
        result = await inlinePatchRecordAction({
          apiName,
          recordId,
          fieldApiName: field.apiName,
          value: localValue,
          fieldKind: field.kind,
        });
      } catch (err) {
        rethrowNavigation(err);
        result = {
          kind: 'error',
          code: 'UNKNOWN',
          message: userMessage(err, 'No se pudo guardar el cambio. Revisá tu conexión.'),
        };
      }
      if (!mountedRef.current) return;
      if (result.kind === 'ok') {
        setErrorMessage(null);
        setMode('view');
        setAnnounce('Guardado');
        onSaved(result.nextValue);
      } else {
        setErrorMessage(result.message);
        setMode('error');
        setAnnounce('Error al guardar');
        onError?.(result.code, result.message);
      }
    });
  }, [apiName, recordId, field.apiName, field.kind, localValue, onSaved, onError]);

  const beginEdit = useCallback(() => {
    if (disabled || mode === 'saving') return;
    setErrorMessage(null);
    setDraft(null);
    setMode('editing');
  }, [disabled, mode]);

  const onViewKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      beginEdit();
    }
  };

  const onEditKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      const tag = (event.target as HTMLElement).tagName;
      if (tag === 'TEXTAREA') return;
      event.preventDefault();
      commit();
    }
  };

  const onEditBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (mode !== 'editing' || popoverKind) return;
    const next = event.relatedTarget as Node | null;
    if (next && cellRef.current?.contains(next)) return;
    cancel();
  };

  // A record found by searching is not in `lookupOptions`: keep its name until the page reloads.
  const lookupMap =
    lookupOptions != null
      ? {
          [field.apiName]:
            picked && !lookupOptions.some((o) => o.value === picked.value)
              ? [...lookupOptions, picked]
              : lookupOptions,
        }
      : undefined;

  const editingBody = (
    <div
      onKeyDown={onEditKeyDown}
      onBlur={popoverKind ? undefined : onEditBlur}
      className="space-y-1"
    >
      <FieldRenderer
        field={field}
        value={localValue}
        mode="edit"
        onChange={setLocalValue}
        onPick={setPicked}
        error={mode === 'error' ? (errorMessage ?? undefined) : undefined}
        lookupOptions={lookupMap}
      />
      {mode === 'saving' ? (
        <p className="text-xs text-text-muted" aria-live="polite">
          Guardando…
        </p>
      ) : null}
      {!popoverKind && mode !== 'saving' ? (
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button
            type="button"
            className="px-2 py-1 text-xs text-text-muted hover:text-text-main"
            onClick={cancel}
            data-testid="inline-field-cancel"
          >
            Cancelar
          </button>
          <button
            type="button"
            className="px-2 py-1 text-xs font-semibold rounded bg-primary text-white hover:bg-primary/90"
            onClick={commit}
            data-testid="inline-field-save"
          >
            Guardar
          </button>
        </div>
      ) : null}
    </div>
  );

  const statusMessage =
    mode === 'saving'
      ? 'Guardando…'
      : mode === 'error'
        ? 'Error al guardar'
        : '';
  return (
    <div
      ref={cellRef}
      className="relative min-w-0"
      data-testid={testId ?? `inline-field-${field.apiName}`}
      data-mode={mode}
      aria-busy={mode === 'saving' || undefined}
      role="group"
      aria-label={`Editar ${field.label}`}
    >
      <span
        className="sr-only"
        aria-live="polite"
        data-testid="inline-field-aria-live"
      >
        {announce || statusMessage}
      </span>
      {mode === 'view' || mode === 'error' ? (
        <div
          role={disabled ? undefined : 'button'}
          tabIndex={disabled ? undefined : 0}
          onClick={beginEdit}
          onKeyDown={onViewKeyDown}
          aria-label={disabled ? undefined : `Editar ${field.label}`}
          className={
            disabled
              ? 'cursor-default'
              : 'group flex items-start gap-1.5 cursor-pointer rounded-sm px-0.5 -mx-0.5 hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
          }
          data-testid={`${testId ?? `inline-field-${field.apiName}`}-trigger`}
        >
          <div className="min-w-0 flex-1">
            <FieldView
              field={field}
              value={value}
              lookupOptions={lookupMap}
              currency={currency}
            />
            {mode === 'error' && errorMessage ? (
              <p
                className="mt-1 text-xs text-status-danger"
                data-testid="inline-field-error"
              >
                {errorMessage}
              </p>
            ) : null}
          </div>
          {!disabled ? (
            <Pencil
              aria-hidden
              data-testid="inline-field-edit-affordance"
              className="mt-0.5 size-3.5 shrink-0 text-primary opacity-65 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-visible:opacity-100"
              strokeWidth={2}
            />
          ) : null}
        </div>
      ) : popoverKind ? (
        <>
          <FieldView field={field} value={value} lookupOptions={lookupMap} currency={currency} />
          <InlinePopover
            anchorRef={cellRef}
            onClose={cancel}
            title={field.label}
          >
            {editingBody}
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="px-2 py-1 text-xs text-text-muted hover:text-text-main"
                onClick={cancel}
                data-testid="inline-field-cancel"
              >
                Cancelar
              </button>
              <button
                type="button"
                className="px-2 py-1 text-xs font-semibold rounded bg-primary text-white hover:bg-primary/90 disabled:opacity-50"
                onClick={commit}
                disabled={mode === 'saving'}
              >
                Guardar
              </button>
            </div>
          </InlinePopover>
        </>
      ) : (
        editingBody
      )}
    </div>
  );
}
