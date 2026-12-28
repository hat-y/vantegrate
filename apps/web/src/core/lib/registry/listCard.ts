/**
 * What a record says in a list on a phone (design/listas-excel/05): its name, a line under it, a
 * main figure and what is worth saying about it. Which fields, per object, is in `listProfiles`.
 */

import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import type { StatusBadgeStatus } from '@/core/components/ui/StatusBadge';
import { statusVariant } from '@/core/components/ui/statusVariant';
import { formatCents } from '@/core/lib/money';
import { fieldBaseName, isMoneyCents } from './defaultListColumns';
import { labelForPicklistValue } from './picklistLabels';
import { computedColumns } from './computedColumns';
import { listProfile, type ListMark } from './listProfiles';

export interface CardSummary {
  meta: string[];
  figure: string | null;
  notes: Array<{ text: string; tone?: ListMark['tone']; badge?: StatusBadgeStatus }>;
  /** Columns the summary already says: field ids and computed column ids. */
  covers: string[];
}

/** States that say nothing: most records are in them. */
const QUIET = new Set(['activo', 'active']);

export function cardSummary(
  objectKey: string,
  record: RecordEnvelope,
  /** The fields the person reads. */
  fields: ReadonlyArray<FieldDefinition>,
  lookupOptions: Record<string, Array<{ value: string; label: string }>> | undefined,
): CardSummary | null {
  const profile = listProfile(objectKey);
  if (!profile || profile.plainCard) return null;
  const data = (record.data ?? {}) as Record<string, unknown>;
  const byName = new Map(fields.map((f) => [fieldBaseName(f.apiName), f]));
  const covers: string[] = [];
  const computed = computedColumns(objectKey);

  const say = (name: string): string => {
    const counted = computed.find((c) => c.id === name);
    if (counted) {
      covers.push(counted.id);
      const value = counted.render(record);
      return typeof value === 'string' && value !== '—' ? value : '';
    }
    const field = byName.get(name.toLowerCase());
    if (!field) return '';
    covers.push(field.id);
    const value = data[field.apiName.replace(/__c$/, '')];
    if (value == null || value === '') return '';
    // A name nobody resolved is never shown as its identifier.
    if (field.kind === 'lookup') {
      return lookupOptions?.[field.apiName]?.find((o) => o.value === value)?.label ?? '';
    }
    if (isMoneyCents(field)) return formatCents(Number(value), String(data.currency ?? ''));
    return String(value);
  };

  const meta = profile.card.meta.map(say).filter(Boolean);
  const figure = profile.card.figure ? say(profile.card.figure) || null : null;
  const notes: CardSummary['notes'] = [];
  for (const [name, mark] of Object.entries(profile.marks ?? {})) {
    const field = byName.get(name);
    const found = field ? mark(data) : null;
    if (field && found) {
      covers.push(field.id);
      notes.push(found);
    }
  }
  const status = byName.get('status');
  if (status) {
    covers.push(status.id);
    const value = String(data.status ?? '');
    if (value && (profile.card.everyState || !QUIET.has(value))) {
      notes.push({ text: labelForPicklistValue(status, value), badge: statusVariant(value) });
    }
  }
  return { meta, figure, notes, covers };
}
