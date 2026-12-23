import type { ArconteSettings } from '../lib/contract';

export type NumberKey =
  | 'confidenceThreshold'
  | 'timeoutSec'
  | 'amountPercent'
  | 'pricePercent'
  | 'oldDays'
  | 'dueSoonDays'
  | 'manualMinutes';

/** What the person changed and has not saved yet. A save sends these members and no other. */
export interface Edits {
  features: Record<string, boolean>;
  numbers: Partial<Record<NumberKey, string>>;
  fiscalFormats?: string[];
  defaultDays?: number;
  defaultExportFormat?: string;
}

export const NO_EDITS: Edits = { features: {}, numbers: {} };

export function isDirty(e: Edits): boolean {
  return (
    Object.keys(e.features).length > 0 ||
    Object.keys(e.numbers).length > 0 ||
    e.fiscalFormats !== undefined ||
    e.defaultDays !== undefined ||
    e.defaultExportFormat !== undefined
  );
}

/** A whole number is sent as a number; anything else as typed, so the API answers its own message. */
function integerOrText(text: string): number | string {
  const t = text.trim();
  return /^-?\d+$/.test(t) ? Number(t) : t;
}

export function bodyOf({ features, numbers, ...rest }: Edits): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (Object.keys(features).length) body.features = features;
  for (const [name, value] of Object.entries(numbers)) {
    if (value !== undefined) body[name] = integerOrText(value);
  }
  for (const [name, value] of Object.entries(rest)) {
    if (value !== undefined) body[name] = value;
  }
  return body;
}

/** The form as a view sees it: the stored settings, the draft and the messages of a refused save. */
export interface Editor {
  settings: ArconteSettings;
  edits: Edits;
  setEdits: (change: (edits: Edits) => Edits) => void;
  readOnly: boolean;
  /** The message of a JSON pointer, to show next to its field. */
  errorAt: (pointer: string) => string | undefined;
}
