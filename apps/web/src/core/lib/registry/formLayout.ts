/**
 * How a record window lays its fields (sellium-records S25, S26): what a create asks up front,
 * what waits under «Más datos» and how wide each one is. Everything comes from the description of
 * the fields, so a tenant's own field and a custom object follow without code.
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import { bySection, sectionOf } from './fieldSections';
import { displayFieldLabel } from './entityLabels';

/** An object that asks for nothing in particular shows everything while it has this many. */
export const FEW_FIELDS = 6;

export interface FormGroup {
  key: string;
  /** Absent for the general fields that open a window or stand alone. */
  label?: string;
  fields: FieldDefinition[];
}

/** The system's: moved by steps or actions, made from another value, or uploaded as files. */
export function isInNoForm(field: FieldDefinition): boolean {
  const fill = field.systemFilled;
  if (fill === 'always' || fill === 'byAction' || fill === 'files') return true;
  return fill === 'whenEmpty' && field.askOnCreate === false;
}

const inOrder = (a: FieldDefinition, b: FieldDefinition) =>
  (a.formOrder ?? a.displayOrder) - (b.formOrder ?? b.displayOrder);

const isName = (field: FieldDefinition) => field.apiName === 'Name' || field.apiName === 'Name__c';

/** A create cannot be saved while this is empty. */
const mustBeTyped = (field: FieldDefinition) =>
  field.required && (field.defaultValue == null || field.defaultValue === '');

/** By section, the general one first (`first`) or last, with what its loose fields are. */
function groups(fields: FieldDefinition[], general: 'first' | 'last'): FormGroup[] {
  const found: FormGroup[] = [];
  const sorted = [...fields].sort(
    (a, b) =>
      sectionOf(a).order - sectionOf(b).order ||
      Number(isName(b)) - Number(isName(a)) ||
      inOrder(a, b) ||
      bySection(a, b),
  );
  for (const field of sorted) {
    const section = sectionOf(field);
    const isGeneral = section['key'] === 'general';
    const last = found[found.length - 1];
    if (last && last['key'] === section['key']) last.fields.push(field);
    else found.push({ key: section['key'], fields: [field], ...(isGeneral ? {} : { label: section.label }) });
  }
  if (general === 'first') return found;
  const loose = found.find((group) => group['key'] === 'general');
  if (!loose) return found;
  const rest = found.filter((group) => group !== loose);
  const heading =
    rest.length > 0 && loose.fields.length > 1 ? sentence(loose.fields.map(displayFieldLabel)) : undefined;
  return [...rest, { ...loose, ...(heading ? { label: heading } : {}) }];
}

/** «Entrega, pago, origen y notas»: an acronym keeps its capitals. */
function sentence(words: string[]): string {
  const said = words.map((word, i) =>
    i > 0 && word[1] === word[1]?.toLowerCase() ? word[0].toLowerCase() + word.slice(1) : word,
  );
  return said.length < 2 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} y ${said[said.length - 1]}`;
}

/**
 * A create window: `top` holds what is asked (`askOnCreate`), what cannot be saved without and what
 * the window already carries (`seeded`); the rest waits in `more`. An object that asks for nothing
 * shows all of its fields when they are few, else only what it cannot be saved without.
 * `fields` are the ones the person may write.
 */
export function createLayout(fields: FieldDefinition[], seeded: ReadonlySet<string> = new Set()) {
  const offered = fields.filter(
    (f) => !isInNoForm(f) && (f.askOnCreate !== false || mustBeTyped(f)),
  );
  const asks = offered.some((f) => f.askOnCreate);
  const up = (f: FieldDefinition) => {
    if (mustBeTyped(f) || seeded.has(f.apiName)) return true;
    if (asks) return Boolean(f.askOnCreate);
    return offered.length <= FEW_FIELDS || isName(f);
  };
  // What is asked goes in the order it is asked; without that, by section as in the record.
  const top = offered
    .filter(up)
    .sort(
      asks
        ? inOrder
        : (a, b) =>
            sectionOf(a).order - sectionOf(b).order || Number(isName(b)) - Number(isName(a)) || inOrder(a, b),
    );
  const more = groups(
    offered.filter((f) => !up(f)),
    'last',
  );
  const summary = sentence(
    more.flatMap((group) =>
      group['key'] === 'general' ? group.fields.map(displayFieldLabel) : [group.label as string],
    ),
  );
  return { top, more, summary };
}

/** An edit window: every section at once. */
export function editLayout(fields: FieldDefinition[]): FormGroup[] {
  return groups(
    fields.filter((f) => !isInNoForm(f)),
    'first',
  );
}

const LONG_TEXT = /note|nota|desc|comment|observ|detail|detalle|direccion|address/i;

/** Columns of 12 when the description does not say: by kind and size. */
export function spanOf(field: FieldDefinition): number {
  if (field.formSpan) return field.formSpan;
  if (isName(field)) return 6;
  switch (field.kind) {
    case 'number':
    case 'boolean':
      return 3;
    case 'date':
    case 'picklist':
      return 4;
    case 'lookup':
      return 6;
    case 'text': {
      const max = (field.config as { maxLength?: unknown } | null)?.maxLength;
      return LONG_TEXT.test(field.apiName) || (typeof max === 'number' && max >= 200) ? 12 : 6;
    }
    default:
      return 12;
  }
}
