'use client';

// ---------------------------------------------------------------------------
// LookupField.tsx — client widget for `kind: 'lookup'` fields.
//
// Slice 3 of feat/entity-form-prod-readiness. EntityForm usually passes a
// server-hydrated option list. When the parent modal omits it (related-list
// create, Pedido line editor), this widget loads the target object's records
// so every generic combobox behaves the same.
//
// Why a wrapper around ModelCombobox:
//   ModelCombobox is the only in-house combobox with
//   proper ARIA semantics. It lives under forms/ and is wrapped here
//   so the lookup-specific concerns (label-to-id mapping, target lookup,
//   dev-warning fallback) live in their own file. The wrapper never
//   modifies ModelCombobox's behaviour; it only translates inputs and
//   outputs.
//
// Target resolution:
//   - Prefer field.config.targetObjectKey when set.
//   - Else fall back to the Id-suffix heuristic (e.g. customerId -> related apiName).
//   - Else render the UnsupportedFieldBadge with a developer warning.
//   The same rule lives in src/custom/lib/lookupTarget.ts and is shared
//   with EntityScreen (server-side hydration).
// ---------------------------------------------------------------------------

import { useMemo, useState } from 'react';
import ModelCombobox from '@/core/components/forms/ModelCombobox';
import { resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { LOOKUP_FAILED } from '@/core/lib/registry/lookupNames';
import { searchedBy, searchesServer } from '@/core/lib/registry/lookupSearchWords';
import { useOptionalPermissions } from '@/core/components/entity/PermissionProvider';
import { useLookupOptionsQuery, useLookupSearch } from './useLookupOptions';
import { LOOKUP_PAGE_SIZE, type LookupOption } from './lookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface LookupFieldProps {
  field: FieldDefinition;
  value: unknown;
  onChange: (next: string) => void;
  error?: string;
  /** Server-hydrated catalogue. Empty/omitted → fetch the lookup target. */
  options?: LookupOption[];
  /** The chosen record itself, which may come from a server search and not be in `options`. */
  onPick?: (option: LookupOption) => void;
  /** A second text of an option, after its name. */
  detailOf?: (option: LookupOption) => string | undefined;
  /** Options that are shown but cannot be chosen; the caller says why. */
  isBlocked?: (option: LookupOption) => boolean;
  /** Matches an external <label htmlFor>. */
  inputId?: string;
  placeholder?: string;
  /** The accessible name when there is no <label>. */
  label?: string;
}

// ---------------------------------------------------------------------------
// Unsupported-field badge — dev-facing message passed in by the caller.
// ---------------------------------------------------------------------------

function UnsupportedFieldBadge({ message }: { message: string }) {
  return (
    <span
      data-testid="unsupported-field"
      className="inline-block bg-surface-alt border border-border-subtle rounded px-3 py-2 text-sm text-text-muted italic"
      aria-readonly="true"
    >
      {message}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function LookupField({
  field,
  value,
  onChange,
  error,
  options,
  onPick,
  detailOf,
  isBlocked,
  inputId,
  placeholder,
  label,
}: LookupFieldProps) {
  const target = resolveLookupTarget(field);
  const currentId = typeof value === 'string' ? value : '';
  const { options: resolvedOptions, failed, denied, retry } = useLookupOptionsQuery(target, options);
  const grants = useOptionalPermissions()?.grants;
  const knownBy = searchedBy(target, grants);
  const byServer = searchesServer(target);

  const capped = resolvedOptions.filter((o) => !o.unresolved).length >= LOOKUP_PAGE_SIZE;
  const search = useLookupSearch(target, capped || byServer);
  // While the server answers about a whole catalogue, its names are matched here at once.
  const found = search.pending && !capped ? undefined : search.result;
  const [picked, setPicked] = useState<LookupOption | null>(null);

  // Everything goes by id: two records may share a name. A reference without a name (unresolved,
  // or outside the catalogue) keeps its id in the form, shows why, and is not a choice.
  const { ids, labelOf, byId } = useMemo(() => {
    const byId = new Map<string, LookupOption>();
    for (const opt of [...resolvedOptions, ...(found?.options ?? []), ...(picked ? [picked] : [])]) {
      if (!byId.has(opt.value) || !opt.unresolved) byId.set(opt.value, opt);
    }
    return {
      byId,
      ids: (found?.options ?? resolvedOptions).filter((o) => !o.unresolved).map((o) => o.value),
      labelOf: (id: string) => (id ? (byId.get(id)?.label ?? LOOKUP_FAILED) : ''),
    };
  }, [resolvedOptions, found, picked]);

  const note = !capped && !found?.more
    ? undefined
    : search.pending
      ? 'Buscando…'
      : search.failed
        ? 'No se pudo buscar. Se muestran las opciones cargadas.'
        : found
          ? found.more
            ? 'Hay más resultados. Escribí más para acotar.'
            : undefined
          : 'Hay más: escribí para buscar.';

  const choose = (id: string) => {
    const option = byId.get(id);
    setPicked(option ?? null);
    if (option) onPick?.(option);
    onChange(id);
  };

  if (!target) {
    // Dev-facing warning: the field carries no target objectKey and no
    // Id-suffix heuristic applies. Render the badge with the explicit
    // message that names the missing config key, so the next developer
    // who sees this knows exactly what to fix.
    return (
      <div className="space-y-1">
        <UnsupportedFieldBadge message="Falta targetObjectKey u objectApiName en field.config" />
        <input
          type="hidden"
          name={field.apiName}
          value={currentId}
          readOnly
        />
        {error ? (
          <p
            id={`field-error-${field.apiName}`}
            role="alert"
            className="text-sm text-status-danger"
          >
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <ModelCombobox
        value={currentId}
        options={ids}
        labelOf={labelOf}
        detailOf={detailOf ? (id) => { const o = byId.get(id); return o && detailOf(o); } : undefined}
        blockedOf={isBlocked ? (id) => { const o = byId.get(id); return o !== undefined && isBlocked(o); } : undefined}
        id={inputId}
        label={label}
        invalid={Boolean(error)}
        allowFreeEntry={false}
        onChange={choose}
        search={
          capped || byServer
            ? { onType: search.onType, matched: Boolean(found), pending: search.pending, whole: !capped, note }
            : undefined
        }
        placeholder={placeholder ?? (knownBy ? `Buscar por ${knownBy}` : 'Buscar…')}
      />
      {denied ? (
        <p role="alert" className="text-sm text-status-danger">
          {`No tenés permiso para elegir «${label ?? field.label}». Pedíselo a un administrador.`}
        </p>
      ) : failed ? (
        <p role="alert" className="text-sm text-status-danger">
          No se pudieron cargar las opciones.{' '}
          <button type="button" onClick={retry} className="font-semibold underline">
            Reintentar
          </button>
        </p>
      ) : null}
      {error ? (
        <p
          id={`field-error-${field.apiName}`}
          role="alert"
          className="text-sm text-status-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
