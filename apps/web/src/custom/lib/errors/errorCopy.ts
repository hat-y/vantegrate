import type { FieldDefinition } from '@/custom/types/customObjects';

const ERROR_CODE_COPY: Record<string, string> = {
  VALIDATION: 'Revisá los datos ingresados.',
  VALIDATION_ERROR: 'Revisá los datos ingresados.',
  SCHEMA_VALIDATION: 'La respuesta del servidor no tiene un formato válido.',
  RESERVED_FIELD: 'Este campo está reservado y no se puede modificar.',
  OBJECT_NOT_FOUND: 'No se encontró el objeto solicitado.',
  RECORD_NOT_FOUND: 'No se encontró el registro solicitado.',
  CUSTOMER_NOT_FOUND: 'No se encontró el cliente.',
  PRODUCT_NOT_FOUND: 'No se encontró el producto.',
  LOOKUP_TARGET_MISSING: 'El registro relacionado no existe o está inactivo.',
  STOCK_INSUFFICIENT: 'No hay stock suficiente para confirmar el pedido.',
  INVALID_STATE_TRANSITION:
    'Ese cambio de estado no es válido para este pedido.',
  ORDER_EMPTY: 'El pedido no tiene productos.',
  PROMOTED_COLUMN_PENDING: 'Este campo todavía está terminando de configurarse.',
  FORBIDDEN: 'No tenés permisos para realizar esta acción.',
  FIELD_PERMISSION: 'No tenés permiso para este campo.',
  READ_ONLY_FIELD: 'Este campo es de solo lectura y no se puede modificar.',
  UNKNOWN_FIELD: 'Se envió un campo que no existe en este objeto.',
  EMPTY_PATCH: 'No hay cambios para guardar.',
  INVALID_FILTER_KEY: 'El filtro usa un campo que no existe o no se puede filtrar.',
  PRECONDITION_FAILED:
    'La vista cambió desde que la abriste. Recargá e intentá de nuevo.',
  VIEW_LIMIT_REACHED:
    'Alcanzaste el máximo de vistas guardadas para este objeto.',
  APP_DENIED: 'No tenés acceso a esta aplicación.',
};

const FALLBACK_ERROR_COPY = 'Ocurrió un error. Intentá de nuevo.';
const FALLBACK_ISSUE_COPY = 'revisá el valor ingresado';

const ISSUE_PHRASES: Array<[phrase: string, suffix: string]> = [
  ['invalid input: expected number, received string', 'debe ser un número'],
  ['invalid input: expected date, received string', 'debe ser una fecha válida'],
  ['invalid input: expected boolean, received string', 'debe ser sí o no'],
  ['value must be one of:', 'seleccioná una opción válida'],
];

/** Spanish copy for a backend error code, or undefined when there is none (no generic fallback). */
export function errorCopyForCode(code: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(ERROR_CODE_COPY, code)
    ? ERROR_CODE_COPY[code]
    : undefined;
}

/** Map a CustomObjectError.code to a Spanish banner copy. */
export function humanizeErrorCode(code: string): string {
  return ERROR_CODE_COPY[code] ?? FALLBACK_ERROR_COPY;
}

function issueSuffix(message: string): string {
  const normalized = message.trim().toLowerCase();
  for (const [phrase, suffix] of ISSUE_PHRASES) {
    if (normalized.includes(phrase)) return suffix;
  }
  if (normalized === 'required') return 'este campo es obligatorio';
  return FALLBACK_ISSUE_COPY;
}

/**
 * Translate a backend validation issue to a Spanish field-level message.
 * Nested paths resolve their final segment against the field apiName.
 */
export function humanizeIssue(
  issue: { path: string; message: string },
  fields: FieldDefinition[],
): string {
  if (!issue.path) return issueSuffix(issue.message);

  const apiName = issue.path.split('.').pop() ?? issue.path;
  const field = fields.find((candidate) => candidate.apiName === apiName);
  const label = field?.label ?? issue.path;
  return `${label}: ${issueSuffix(issue.message)}`;
}
