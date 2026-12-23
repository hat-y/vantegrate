'use client';

// ---------------------------------------------------------------------------
// FieldWidget.tsx — per-strategy form widget dispatcher.
//
// Given a FieldDefinition (kind + config), renders the appropriate input
// widget. Supports text, number, date, boolean, and picklist.
//
// Lookup is delegated to LookupField (slice 3 of
// feat/entity-form-prod-readiness) — this dispatcher no longer handles it
// directly. FieldRenderer routes lookup fields to LookupField with the
// server-hydrated options.
// ---------------------------------------------------------------------------

import React, { useMemo, useState } from 'react';
import type { FieldDefinition } from '@/core/types/customObjects';
import {
  coerceMoneyDraftToCents,
  formatMajorFromCents,
  isMoneyDraft,
  parseMoneyDraftToCents,
} from './moneyDraft';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface FieldWidgetProps {
  field: FieldDefinition;
  value: unknown;
  onChange: (next: unknown) => void;
  error?: string;
  disabled?: boolean;
  /** Matches the external <label htmlFor> when provided by EntityForm. */
  inputId?: string;
}

const MONEY_CENTS_FIELDS = new Set([
  'priceCents',
  'totalCents',
  'unitPriceCents',
  'costCents',
]);

const IMAGE_LIST_FIELDS = new Set(['imageKeys', 'images', 'ImageKeys']);

function isMoneyCentsField(field: FieldDefinition): boolean {
  return MONEY_CENTS_FIELDS.has(field.apiName);
}

function isImageListField(field: FieldDefinition): boolean {
  return IMAGE_LIST_FIELDS.has(field.apiName);
}

function parseImageList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      /* fall through */
    }
  }
  return trimmed
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function serializeImageList(items: string[]): string {
  return items.join('\n');
}

// ---------------------------------------------------------------------------
// Per-kind sub-components
// ---------------------------------------------------------------------------

function TextField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const config = field.config as { maxLength?: number; regex?: string; placeholder?: string } | undefined;
  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <input
        id={inputId}
        type="text"
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        maxLength={config?.maxLength}
        pattern={config?.regex}
        placeholder={config?.placeholder}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function NumberField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const config = field.config as { min?: number; max?: number; multipleOf?: number; placeholder?: string } | undefined;
  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <input
        id={inputId}
        type="number"
        value={value != null ? String(value) : ''}
        onChange={(e) => {
          const raw = e.target.value;
          onChange(raw === '' ? undefined : Number(raw));
        }}
        min={config?.min}
        max={config?.max}
        step={config?.multipleOf}
        placeholder={config?.placeholder}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Edit major currency units; persist integer cents for priceCents* fields. */
function MoneyCentsField({
  field,
  value,
  onChange,
  error,
  disabled,
  inputId,
}: FieldWidgetProps) {
  const cents =
    typeof value === 'number' && Number.isFinite(value)
      ? value
      : value != null && value !== ''
        ? Number(value)
        : NaN;
  const [draft, setDraft] = useState<string | null>(null);
  const display =
    draft !== null
      ? draft
      : Number.isFinite(cents)
        ? formatMajorFromCents(cents)
        : '';

  const commitDraft = (raw: string, { coerce }: { coerce: boolean }) => {
    const parsed = coerce
      ? coerceMoneyDraftToCents(raw)
      : parseMoneyDraftToCents(raw);
    if (parsed === null) return;
    onChange(parsed);
  };

  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <input
        id={inputId}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={display}
        onFocus={() => {
          setDraft(Number.isFinite(cents) ? formatMajorFromCents(cents) : '');
        }}
        onChange={(e) => {
          const raw = e.target.value;
          if (!isMoneyDraft(raw)) return;
          setDraft(raw);
          commitDraft(raw, { coerce: false });
        }}
        onBlur={() => {
          if (draft !== null) {
            commitDraft(draft, { coerce: true });
            setDraft(null);
          }
        }}
        disabled={disabled}
        placeholder="0"
        aria-invalid={!!error}
        aria-describedby={
          error
            ? `field-error-${field.apiName}`
            : `field-hint-${field.apiName}`
        }
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      <p id={`field-hint-${field.apiName}`} className="text-xs text-text-muted">
        {field.label} en la moneda elegida (ej. 1299 o 1299,50).
      </p>
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ImageListField({
  field,
  value,
  onChange,
  error,
  disabled,
  inputId,
}: FieldWidgetProps) {
  // Local edits are tagged with the `value` they were made against; once the
  // parent sends a different value the list is derived from it again (no
  // sync effect).
  const [local, setLocal] = useState<{ source: unknown; items: string[] } | null>(
    null,
  );
  const items = useMemo(
    () => (local && local.source === value ? local.items : parseImageList(value)),
    [local, value],
  );
  const [draft, setDraft] = useState('');

  function commit(next: string[]) {
    setLocal({ source: value, items: next });
    onChange(serializeImageList(next));
  }

  function addUrl() {
    const url = draft.trim();
    if (!url) return;
    // Public https URLs or same-origin paths served from /public (seed PNGs).
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) return;
    if (items.includes(url)) {
      setDraft('');
      return;
    }
    commit([...items, url]);
    setDraft('');
  }

  return (
    <div
      className="w-full space-y-3 text-left"
      data-testid={`image-list-${field.apiName}`}
      data-field-apiname={field.apiName}
    >
      {items.length > 0 ? (
        <ul className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {items.map((url, index) => (
            <li
              key={`${url}-${index}`}
              className="relative group rounded-lg border border-border-subtle bg-surface-alt/40 overflow-hidden"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt=""
                className="aspect-square w-full object-cover bg-surface"
              />
              <button
                type="button"
                disabled={disabled}
                onClick={() => commit(items.filter((_, i) => i !== index))}
                className="absolute right-1.5 top-1.5 rounded-md bg-surface/95 px-2 py-0.5 text-[11px] font-semibold text-status-danger border border-border-subtle opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity disabled:opacity-50"
                aria-label={`Quitar imagen ${index + 1}`}
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-text-muted rounded-lg border border-dashed border-border-subtle px-3 py-4 text-center">
          Todavía no hay imágenes. Agregá una URL pública o una ruta
          `/products/…` del catálogo.
        </p>
      )}

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id={inputId}
          type="url"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addUrl();
            }
          }}
          placeholder="https://… o /products/…"
          disabled={disabled}
          aria-invalid={!!error}
          className="w-full flex-1 bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
        />
        <button
          type="button"
          onClick={addUrl}
          disabled={disabled || !draft.trim()}
          className="shrink-0 px-3 py-2 rounded-lg text-sm font-semibold bg-primary text-white hover:bg-primary/90 disabled:opacity-50"
        >
          Agregar URL
        </button>
      </div>
      <p className="text-xs text-text-muted">
        URL pública por ahora. Subir archivo desde el equipo llega con el
        almacenamiento de medios en core.
      </p>
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function DateField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const config = field.config as { format?: string; placeholder?: string } | undefined;
  const inputType = config?.format === 'datetime' ? 'datetime-local' : 'date';
  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <input
        id={inputId}
        type={inputType}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        placeholder={config?.placeholder}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BooleanField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <select
        id={inputId}
        value={value === true ? 'true' : value === false ? 'false' : ''}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'true') onChange(true);
          else if (v === 'false') onChange(false);
          else onChange(undefined);
        }}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      >
        <option value="">—</option>
        <option value="true">Sí</option>
        <option value="false">No</option>
      </select>
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function PicklistField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const config = field.config as {
    options?: Array<string | { value: string; label: string }>;
  } | undefined;
  const options = (config?.options ?? []).map((opt) =>
    typeof opt === 'string' ? { value: opt, label: opt } : opt,
  );
  return (
    <div className="w-full space-y-1 text-left" data-field-apiname={field.apiName}>
      <select
        id={inputId}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value || undefined)}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      >
        <option value="">—</option>
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ArrayField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const config = field.config as { placeholder?: string } | undefined;
  const [items, setItems] = useState<string[]>(() =>
    Array.isArray(value) ? value.map((item) => String(item)) : [],
  );

  function update(next: string[]) {
    setItems(next);
    onChange(next);
  }

  return (
    <div className="w-full space-y-2 text-left" data-field-apiname={field.apiName}>
      {items.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <input
            id={index === 0 ? inputId : undefined}
            type="text"
            value={item}
            onChange={(event) => {
              const next = [...items];
              next[index] = event.target.value;
              update(next);
            }}
            placeholder={config?.placeholder}
            disabled={disabled}
            aria-label={`${field.label} ${index + 1}`}
            aria-invalid={!!error}
            aria-describedby={error ? `field-error-${field.apiName}` : undefined}
            className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => update(items.filter((_, itemIndex) => itemIndex !== index))}
            disabled={disabled}
            aria-label={`Eliminar elemento ${index + 1}`}
            className="px-3 py-2 text-sm text-status-danger border border-status-danger/30 rounded-md hover:bg-status-danger-soft transition-colors disabled:opacity-50"
          >
            −
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => update([...items, ''])}
        disabled={disabled}
        aria-label="Agregar elemento"
        className="px-3 py-2 bg-surface-alt text-text-main rounded text-sm font-medium hover:bg-surface-alt/70 transition-colors disabled:opacity-50"
      >
        + Agregar
      </button>
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// URL fields — `image` and `link` both store an http(s) URL string.
// Image adds a live thumbnail when the URL is renderable; file upload needs
// object storage (not wired yet) — keep URL as the durable contract.
// ---------------------------------------------------------------------------

function UrlField({ field, value, onChange, error, disabled, inputId }: FieldWidgetProps) {
  const url = String(value ?? '').trim();
  const showPreview =
    field.kind === 'image' && /^https?:\/\//i.test(url);

  return (
    <div className="w-full space-y-2 text-left" data-field-apiname={field.apiName}>
      {showPreview ? (
        <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-surface-alt/40 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- remote record URLs are arbitrary */}
          <img
            src={url}
            alt=""
            className="size-14 shrink-0 rounded-md border border-border-subtle object-cover bg-surface"
          />
          <p className="text-xs text-text-muted min-w-0 truncate">{url}</p>
        </div>
      ) : null}
      <input
        id={inputId}
        type="url"
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        placeholder="https://..."
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="w-full bg-surface border border-border-subtle rounded-lg px-3 py-2 text-sm text-left text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      {field.kind === 'image' ? (
        <p className="text-xs text-text-muted">
          Pegá una URL pública. La carga de archivo desde el equipo requiere
          almacenamiento de medios (próximo paso en core).
        </p>
      ) : null}
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export default function FieldWidget({
  field,
  value,
  onChange,
  error,
  disabled,
  inputId,
}: FieldWidgetProps) {
  const props = { field, value, onChange, error, disabled, inputId };
  if (isImageListField(field)) {
    return <ImageListField {...props} />;
  }
  if (isMoneyCentsField(field)) {
    return <MoneyCentsField {...props} />;
  }
  switch (field.kind) {
    case 'text':
      return <TextField {...props} />;
    case 'number':
      return <NumberField {...props} />;
    case 'date':
      return <DateField {...props} />;
    case 'boolean':
      return <BooleanField {...props} />;
    case 'picklist':
      return <PicklistField {...props} />;
    case 'array':
      return <ArrayField {...props} />;
    case 'image':
    case 'link':
      return <UrlField {...props} />;
    default:
      return <TextField {...props} />;
  }
}
