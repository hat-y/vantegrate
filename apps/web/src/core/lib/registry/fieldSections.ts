/** How the schema groups the fields of a record; a field without a section is a General one. */

import type { FieldDefinition } from '@/core/types/customObjects';

const GENERAL = { key: 'general', label: 'General', order: 0 };

export function sectionOf(field: Pick<FieldDefinition, 'section'>) {
  return field.section ?? GENERAL;
}

/** By section, then by display order: the order of the record page and of its forms. */
export function bySection(a: FieldDefinition, b: FieldDefinition): number {
  return sectionOf(a).order - sectionOf(b).order || a.displayOrder - b.displayOrder;
}

/** The fields, already in order, one group per section. */
export function groupBySection(fields: readonly FieldDefinition[]) {
  const groups: Array<{ key: string; label: string; fields: FieldDefinition[] }> = [];
  for (const field of fields) {
    const section = sectionOf(field);
    const last = groups[groups.length - 1];
    if (last && last['key'] === section['key']) last.fields.push(field);
    else groups.push({ key: section['key'], label: section.label, fields: [field] });
  }
  return groups;
}
