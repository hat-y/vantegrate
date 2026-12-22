// ---------------------------------------------------------------------------
// picklistLabels.ts — normalize picklist option shapes + display labels.
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/core/types/customObjects';

export interface PicklistOption {
  value: string;
  label: string;
}

/** Title-case a raw api-ish value: "enviado" → "Enviado". */
export function humanizePicklistValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/**
 * Coerce field.config.options (string[] or {value,label}[]) into a stable list.
 */
export function picklistOptionsFromField(
  field: Pick<FieldDefinition, 'config'> | { config?: unknown },
): PicklistOption[] {
  const config = field.config as
    | { options?: Array<string | { value: string; label: string }> }
    | undefined;
  const raw = config?.options ?? [];
  return raw.map((o) => {
    if (typeof o === 'string') {
      return { value: o, label: humanizePicklistValue(o) };
    }
    const label =
      typeof o.label === 'string' && o.label.trim().length > 0
        ? o.label
        : humanizePicklistValue(o.value);
    return { value: o.value, label };
  });
}

export function labelForPicklistValue(
  field: Pick<FieldDefinition, 'config'> | { config?: unknown },
  value: unknown,
): string {
  if (value == null || value === '') return '';
  const text = String(value);
  const found = picklistOptionsFromField(field).find((o) => o.value === text);
  return found?.label ?? humanizePicklistValue(text);
}

/** In a list, an option labelled «CODE — Name» shows only its code. */
export function listLabelForPicklistValue(
  field: Pick<FieldDefinition, 'config'> | { config?: unknown },
  value: unknown,
): string {
  const label = labelForPicklistValue(field, value);
  return label.startsWith(`${String(value)} — `) ? String(value) : label;
}
