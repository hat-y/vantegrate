/** What a person does not type, as the schema answer says of each field. */

import type { FieldDefinition } from '@/core/types/customObjects';

/** Typed only when the record is new; afterwards it changes through its own action. */
export function isTypedOnlyOnCreate(field: Pick<FieldDefinition, 'systemFilled'>): boolean {
  return field.systemFilled === 'afterCreate';
}

/** Filled by uploading files: its value is never written nor shown. */
export function isNeverShown(field: Pick<FieldDefinition, 'systemFilled'>): boolean {
  return field.systemFilled === 'files';
}
