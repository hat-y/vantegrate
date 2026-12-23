'use client';

// ---------------------------------------------------------------------------
// FieldView.tsx — read-only sibling of FieldWidget.
//
// Lookup view mode resolves the label from server-hydrated options and links
// to the related record (Salesforce-style), with stopPropagation so inline
// edit does not steal the navigation click.
// ---------------------------------------------------------------------------

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import type { FieldDefinition } from '@/core/types/customObjects';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';
import { labelForPicklistValue } from '@/core/lib/registry/picklistLabels';
import { asLookupIds, formatLookupQtyLabel } from '@/core/lib/registry/relatedListValues';
import { MONEY_CENTS_FIELDS } from '@/core/lib/registry/defaultListColumns';
import { formatMoney } from '@/core/modules/arconte/lib/format';
import { LOOKUP_FAILED } from '@/core/lib/registry/lookupNames';
import { objectHasRecordPage } from '@/core/lib/registry/recordPages';
import type { LookupOption } from '@/core/components/forms/lookupOptions';

export interface FieldViewProps {
  field: FieldDefinition;
  value: unknown;
  emptyFallback?: string;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  lookupLabels?: Record<string, Record<string, string>>;
  /** What the record's amounts are in; without it an amount says no currency. */
  currency?: string;
  /** Qty per related id, from items[] lines (Pedido ×2). */
  lookupQty?: Record<string, number>;
}

function formatNumber(value: unknown): string {
  if (value == null) return '';
  const n = Number(value);
  if (Number.isNaN(n)) return String(value);
  return n.toLocaleString('es-AR');
}

export function formatMoneyCents(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return formatNumber(value);
  return (n / 100).toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const IMAGE_LIST_API = new Set(['imageKeys', 'images', 'ImageKeys']);

function formatDate(value: unknown, config: unknown): string {
  if (value == null) return '';
  const cfg = config as { format?: string } | undefined;
  try {
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) return String(value);
    if (cfg?.format === 'datetime') {
      return d.toLocaleString('es-AR');
    }
    // A day without a time is that day everywhere: read as UTC midnight, written as UTC.
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
    return d.toLocaleDateString('es-AR', day ? { timeZone: 'UTC' } : undefined);
  } catch {
    return String(value);
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '…';
}

function UnsupportedFieldBadge() {
  return (
    <span
      data-testid="unsupported-field"
      className="inline-block bg-surface-alt border border-border-subtle rounded px-3 py-2 text-sm text-text-muted italic"
      aria-readonly="true"
    >
      campo no soportado todavía
    </span>
  );
}

export default function FieldView({
  field,
  value,
  emptyFallback,
  lookupOptions,
  lookupLabels,
  lookupQty,
  currency,
}: FieldViewProps) {
  const fallback = emptyFallback ?? '—';

  if (value == null || value === '') {
    return (
      <span className="text-text-muted" aria-readonly="true">
        {fallback}
      </span>
    );
  }

  // Stale kind=text FKs still get label+link when the page hydrated options.
  const renderAsLookup =
    field.kind === 'lookup' || lookupOptions?.[field.apiName] != null;

  if (renderAsLookup) {
    const ids = asLookupIds(value);
    if (ids.length === 0) {
      return (
        <span className="text-text-muted" aria-readonly="true">
          {fallback}
        </span>
      );
    }
    const target = resolveLookupTarget(field);
    const slug =
      target && objectHasRecordPage(target) ? resolveEntitySlug({ apiName: target }) : null;
    const shown = ids.slice(0, 3);
    const extra = ids.length - shown.length;
    // A name (and so a link) only when it was obtained; otherwise the reason, never the id.
    const nameFor = (id: string): { name?: string; text: string } => {
      const option = lookupOptions?.[field.apiName]?.find((o) => o.value === id) as
        | LookupOption
        | undefined;
      const name =
        lookupLabels?.[field.apiName]?.[id] ?? (option?.unresolved ? undefined : option?.label);
      return { name, text: formatLookupQtyLabel(name ?? option?.label ?? LOOKUP_FAILED, lookupQty?.[id]) };
    };
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
        {shown.map((id) => {
          const { name, text: label } = nameFor(id);
          if (!name) {
            return (
              <span key={id} className="text-sm text-text-muted">
                {label}
              </span>
            );
          }
          if (slug) {
            return (
              <Link
                key={id}
                href={`/sellium/${slug}/${id}`}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex items-center gap-1 max-w-[12rem] text-primary font-semibold hover:underline"
                data-testid="lookup-record-link"
                title={`Abrir ${label}`}
              >
                <span className="truncate">{label}</span>
                <ArrowUpRight
                  className="size-3.5 shrink-0"
                  aria-hidden="true"
                  strokeWidth={2.25}
                />
              </Link>
            );
          }
          return (
            <span key={id} className="text-sm text-text-main">
              {label}
            </span>
          );
        })}
        {extra > 0 ? (
          <span className="text-xs text-text-muted">+{extra}</span>
        ) : null}
      </span>
    );
  }

  switch (field.kind) {
    case 'number':
      if (MONEY_CENTS_FIELDS.has(field.apiName)) {
        return (
          <span>
            {currency && Number.isFinite(Number(value))
              ? formatMoney(Number(value) / 100, currency)
              : formatMoneyCents(value)}
          </span>
        );
      }
      return <span>{formatNumber(value)}</span>;

    case 'date':
      return <span>{formatDate(value, field.config)}</span>;

    case 'boolean':
      return (
        <span className="badge text-xs px-2 py-0.5 rounded bg-surface-alt">
          {value ? 'Sí' : 'No'}
        </span>
      );

    case 'picklist': {
      // Detail fields: sentence-case text. StatusPath owns stage chrome —
      // avoid a second loud chip.
      const label = labelForPicklistValue(field, value);
      return <span className="text-sm text-text-main">{label}</span>;
    }

    case 'lookup':
      // Unreachable when renderAsLookup is true (always for kind=lookup).
      return <span>{String(value)}</span>;

    case 'image': {
      const url = String(value).trim();
      if (!/^https?:\/\//i.test(url)) {
        return (
          <span className="text-text-muted text-xs truncate max-w-xs inline-block">
            {truncate(url, 80) || fallback}
          </span>
        );
      }
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2.5 max-w-full rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- remote record URLs are arbitrary */}
          <img
            src={url}
            alt=""
            className="size-10 shrink-0 rounded-md border border-border-subtle object-cover bg-surface-alt"
          />
          <span className="text-primary underline truncate text-sm min-w-0">
            {truncate(url, 48)}
          </span>
        </a>
      );
    }

    case 'link': {
      const url = String(value);
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline truncate max-w-xs inline-block"
        >
          {truncate(url, 80)}
        </a>
      );
    }

    case 'text':
      if (IMAGE_LIST_API.has(field.apiName)) {
        const urls = String(value)
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter((u) => /^https?:\/\//i.test(u));
        if (urls.length === 0) {
          return (
            <span className="text-text-muted text-xs">{fallback}</span>
          );
        }
        return (
          <span className="inline-flex flex-wrap gap-1.5">
            {urls.slice(0, 4).map((url) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={url}
                src={url}
                alt=""
                className="size-10 rounded-md border border-border-subtle object-cover bg-surface-alt"
              />
            ))}
            {urls.length > 4 ? (
              <span className="text-xs text-text-muted self-center">
                +{urls.length - 4}
              </span>
            ) : null}
          </span>
        );
      }
      return (
        <span className="truncate max-w-xs inline-block">
          {truncate(String(value), 120)}
        </span>
      );

    default:
      return <UnsupportedFieldBadge />;
  }
}
