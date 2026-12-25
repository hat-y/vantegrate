/** How a list of records writes its columns: the main list of an object and its related lists. */

import { looksLikeOrderReference } from '@/core/lib/registry/looksLikeOrderReference';
import type { ReactNode } from 'react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { statusVariant } from '@/core/components/ui/statusVariant';
import { computedColumns, type ComputedColumn } from '@/core/lib/registry/computedColumns';
import { fieldBaseName, isMoneyCents } from '@/core/lib/registry/defaultListColumns';
import { labelForPicklistValue, listLabelForPicklistValue } from '@/core/lib/registry/picklistLabels';
import { lineQtyByLookupId, scalarCellValue } from '@/core/lib/registry/relatedListValues';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { formatCents } from '@/core/lib/money';
import { listProfile } from '@/core/lib/registry/listProfiles';
import type { EntityListColumn } from './EntityListBulkTable';
import FieldView from './FieldView';

/** A number of an order is an identifier (DESIGN.md: monospace); any other name is emphasised. */
export const nameType = (name: string) => (looksLikeOrderReference(name) ? 'font-mono text-xs' : 'font-semibold');

export function isNameField(field: FieldDefinition): boolean {
  return field.apiName === 'Name' || field.apiName === 'name';
}

export function renderCellValue(
  record: RecordEnvelope,
  field: FieldDefinition,
  lookupOptions: Record<string, Array<{ value: string; label: string }>> | undefined,
  objectKey: string,
): ReactNode {
  const value = scalarCellValue(record, field.apiName, field.kind);
  if (value == null || value === '') return '—';
  if (field.kind === 'lookup' || lookupOptions?.[field.apiName] != null) {
    return (
      <div className="truncate [&>span]:max-w-full [&>span]:flex-nowrap">
        <FieldView
          field={field}
          value={value}
          lookupOptions={lookupOptions}
          lookupQty={lineQtyByLookupId(record, field.apiName)}
        />
      </div>
    );
  }
  const mark = listProfile(objectKey)?.marks?.[fieldBaseName(field.apiName)]?.(record.data ?? {});
  if (mark) {
    return (
      <span className={`font-semibold ${mark.tone === 'danger' ? 'text-status-danger' : 'text-status-warning'}`}>
        {mark.text}
      </span>
    );
  }
  if (field.kind === 'number') {
    // Always with the sign of the record's currency, and none when it is not known.
    if (isMoneyCents(field) && Number.isFinite(Number(value))) {
      return formatCents(Number(value), String(record.data?.currency ?? ''));
    }
    return <FieldView field={field} value={value} />;
  }
  if (field.apiName === 'status' || field.apiName === 'Status') {
    const status = String(value);
    return (
      <StatusBadge status={statusVariant(status)}>
        {labelForPicklistValue(field, value)}
      </StatusBadge>
    );
  }
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  const text =
    field.kind === 'picklist' ? listLabelForPicklistValue(field, value) : String(value);
  return (
    <span className="block truncate" title={text}>
      {text}
    </span>
  );
}

export function columnLayout(
  field: FieldDefinition,
  isName: boolean,
): Pick<EntityListColumn, 'align' | 'width' | 'minWidth' | 'role'> {
  if (isName) return { role: 'name', minWidth: 220 };
  if (fieldBaseName(field.apiName) === 'status') return { role: 'status', width: 130 };
  if (field.kind === 'number') {
    return { align: 'right', width: isMoneyCents(field) ? 170 : 120 };
  }
  if (field.kind === 'picklist' || field.kind === 'boolean' || field.kind === 'date') {
    return { width: 130 };
  }
  const maxLength = (field.config as { maxLength?: number } | null)?.maxLength;
  if (field.kind === 'text' && /e-?mail|correo/i.test(field.apiName)) return { width: 260 };
  // Codes and phones keep a fixed width so names get the room.
  if (field.kind === 'text' && maxLength && maxLength <= 60) return { width: 160 };
  return { minWidth: 150 };
}

export type ListColumn = { field: FieldDefinition } | { computed: ComputedColumn };

/** The field columns with the object's computed ones; with any of those, the status goes last. */
export function withComputed(
  objectKey: string,
  fields: FieldDefinition[],
  computed: readonly ComputedColumn[] = computedColumns(objectKey),
): ListColumn[] {
  const plain = fields.map((field): ListColumn => ({ field }));
  if (computed.length === 0) return plain;
  const isStatus = (c: ListColumn) => 'field' in c && fieldBaseName(c.field.apiName) === 'status';
  return [
    ...plain.filter((c) => !isStatus(c)),
    ...computed.map((c): ListColumn => ({ computed: c })),
    ...plain.filter(isStatus),
  ];
}
