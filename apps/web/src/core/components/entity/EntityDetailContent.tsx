// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to InlineEditableFieldRow; PR5a does not own this debt.
'use client';

import { useMemo, useState } from 'react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { RESERVED_RECORD_KEYS } from '@/core/types/customObjects';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { useExcludedFields } from '@/core/lib/registry/useExcludedFields';
import { isTypedOnlyOnCreate, isWrittenByAction } from '@/core/lib/registry/recordLockedFields';
import { useKeyboard } from '@/core/lib/shortcuts';
import { bySection, groupBySection } from '@/core/lib/registry/fieldSections';
import InlineEditableFieldRow from './InlineEditableFieldRow';
import { fieldAccessFromContext, useFieldAccess, usePermissions } from './PermissionProvider';

function isEmptyFieldValue(value: unknown): boolean {
  return value == null || value === '';
}

export interface EntityDetailContentProps {
  record: RecordEnvelope | null;
  fields: FieldDefinition[];
  recordId: string;
  objectKey: string;
  recordData: Record<string, unknown>;
  onFieldSaved: (apiName: string, nextValue: unknown) => void;
  canEdit: boolean;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  lookupLabels?: Record<string, Record<string, string>>;
  /** «Detalles» already shows something of the record: empty fields are not «no data». */
  hasOwnContent?: boolean;
}

function isStatusField(field: FieldDefinition): boolean {
  return field.apiName === 'status' || field.apiName === 'Status';
}

function isNameField(field: FieldDefinition): boolean {
  return field.apiName === 'Name' || field.apiName === 'name';
}

function isLongFormField(field: FieldDefinition): boolean {
  if (field.kind !== 'text') return false;
  const api = field.apiName.toLowerCase();
  if (/note|nota|desc|comment|observ|detail|detalle/.test(api)) return true;
  const max =
    field.config && typeof field.config === 'object'
      ? (field.config as { maxLength?: unknown }).maxLength
      : undefined;
  return typeof max === 'number' && max >= 200;
}

function FieldBlock({
  field,
  value,
  recordId,
  objectKey,
  canEdit,
  onFieldSaved,
  lookupOptions,
  currency,
}: {
  field: FieldDefinition;
  value: unknown;
  recordId: string;
  objectKey: string;
  canEdit: boolean;
  onFieldSaved: (apiName: string, nextValue: unknown) => void;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  currency?: string;
}) {
  const fls = useFieldAccess(field.apiName);
  if (!fls.canRead) return null;
  return (
    <div className="space-y-1.5 min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-text-muted">
        {displayFieldLabel(field)}
      </dt>
      {field.help ? (
        <p className="text-[11px] text-text-muted -mt-0.5">{field.help}</p>
      ) : null}
      <dd className="text-sm text-text-main border-b border-border-subtle/70 pb-2">
        <InlineEditableFieldRow
          field={field}
          value={value}
          recordId={recordId}
          apiName={objectKey}
          currency={currency}
          lookupOptions={lookupOptions?.[field.apiName]}
          onSaved={(next) => onFieldSaved(field.apiName, next)}
          disabled={!canEdit || !fls.canEdit || isTypedOnlyOnCreate(field) || isWrittenByAction(field)}
          testId={`inline-detail-${field.apiName}`}
        />
      </dd>
    </div>
  );
}

export default function EntityDetailContent({
  fields,
  recordId,
  objectKey,
  recordData,
  onFieldSaved,
  canEdit,
  lookupOptions,
  hasOwnContent = false,
}: EntityDetailContentProps) {
  const [showEmpty, setShowEmpty] = useState(false);
  const keyboard = useKeyboard();
  const reserved = new Set<string>(RESERVED_RECORD_KEYS);
  const perms = usePermissions();
  const excludedFields = useExcludedFields(objectKey, fields);
  // As the header writes it: the record's currency, when the person may read it.
  const currency =
    fieldAccessFromContext(perms, 'currency').canRead && typeof recordData.currency === 'string'
      ? recordData.currency
      : undefined;

  const baseVisible = useMemo(
    () =>
      [...fields]
        .filter((f) => {
          if (reserved.has(f.apiName)) return false;
          if (isStatusField(f)) return false;
          // Title already owns the name — never echo it as a Detalles row.
          if (isNameField(f)) return false;
          // Lookups live under Relacionados (outbound + inbound lists).
          if (f.kind === 'lookup') return false;
          // Pedido line qty/product belong on the line-items editor
          // (see useExcludedFields → EntityExtension seam).
          if (excludedFields.has(f.apiName)) return false;
          // The reason of a cancellation exists only in what is cancelled.
          if (isWrittenByAction(f) && recordData.status !== 'cancelado') return false;
          if (!fieldAccessFromContext(perms, f.apiName).canRead) return false;
          return true;
        })
        .sort(bySection),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reserved is stable Set
    [fields, perms, objectKey, recordData.status],
  );

  const emptyCount = baseVisible.filter((f) =>
    isEmptyFieldValue(recordData[f.apiName]),
  ).length;

  const visibleFields = showEmpty
    ? baseVisible
    : baseVisible.filter((f) => !isEmptyFieldValue(recordData[f.apiName]));

  const sections = groupBySection(visibleFields);
  // A record with nothing but General keeps its long texts under their own heading.
  const onlyGeneral = visibleFields.every((f) => !f.section || f.section.order === 0);
  const isHollow = !hasOwnContent && visibleFields.length === 0 && emptyCount > 0 && !showEmpty;

  const block = (field: FieldDefinition) => (
    <FieldBlock
      key={field.id}
      field={field}
      value={recordData[field.apiName]}
      recordId={recordId}
      objectKey={objectKey}
      canEdit={canEdit}
      onFieldSaved={onFieldSaved}
      lookupOptions={lookupOptions}
      currency={currency}
    />
  );

  return (
    <section data-testid="entity-detail-content" className="space-y-8 p-5 md:p-6">
      {canEdit ? (
        <p className="text-xs text-text-muted -mt-2" data-testid="entity-detail-edit-hint">
          {keyboard === 'none' ? 'Tocá' : 'Clic'} en un campo para editarlo. <span className="font-semibold text-text-main">Editar</span> {keyboard === 'none' ? '' : '(o tecla E) '}abre el formulario completo.
        </p>
      ) : null}

      {isHollow ? (
        <div
          className="rounded-xl border border-border-subtle bg-surface-workspace px-5 py-6 space-y-3"
          data-testid="entity-detail-hollow"
        >
          <p className="text-sm text-text-main">
            Este registro todavía no tiene datos en Detalles.
          </p>
          <p className="text-xs text-text-muted">
            Completá {emptyCount === 1 ? 'el campo vacío' : `los ${emptyCount} campos vacíos`} para
            armar el perfil.
          </p>
          <button
            type="button"
            className="inline-flex items-center min-h-11 sm:min-h-9 px-3.5 rounded-md text-sm font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
            onClick={() => setShowEmpty(true)}
            data-testid="entity-detail-complete-profile"
          >
            Completar perfil
          </button>
        </div>
      ) : null}

      {sections.map((section, at) => {
        const long = onlyGeneral ? section.fields.filter(isLongFormField) : [];
        const short = section.fields.filter((f) => !long.includes(f));
        const name = section['key'];
        return (
          <div
            key={name}
            data-testid={`entity-section-${name}`}
            className={`space-y-8 ${at > 0 ? 'border-t border-border-subtle pt-6' : ''}`}
          >
            {short.length > 0 ? (
              <div className="space-y-3">
                <h3 className="font-display text-sm font-bold text-text-main tracking-tight">
                  {name === 'general' ? 'Información' : section.label}
                </h3>
                <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-6">
                  {short.map((field) =>
                    isLongFormField(field) ? (
                      <div key={field.id} className="md:col-span-2 min-w-0">
                        {block(field)}
                      </div>
                    ) : (
                      block(field)
                    ),
                  )}
                </dl>
              </div>
            ) : null}
            {long.length > 0 ? (
              <div
                className={`space-y-3 ${short.length > 0 ? 'border-t border-border-subtle pt-6' : ''}`}
              >
                <h3 className="font-display text-sm font-bold text-text-main tracking-tight">
                  Notas y detalle
                </h3>
                <dl className="grid grid-cols-1 gap-y-6">{long.map(block)}</dl>
              </div>
            ) : null}
          </div>
        );
      })}

      {visibleFields.length === 0 && !isHollow && !hasOwnContent ? (
        <p className="text-sm text-text-muted" data-testid="entity-detail-content-empty">
          Este objeto solo tiene nombre y estado — no hay más campos en Detalles.
        </p>
      ) : null}

      {emptyCount > 0 && !isHollow ? (
        <div className="pt-1">
          <button
            type="button"
            className="min-h-11 sm:min-h-9 text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-sm"
            onClick={() => setShowEmpty((v) => !v)}
            data-testid="entity-detail-toggle-empty"
          >
            {showEmpty
              ? 'Ocultar campos vacíos'
              : `Mostrar campos vacíos (${emptyCount})`}
          </button>
        </div>
      ) : null}
    </section>
  );
}
