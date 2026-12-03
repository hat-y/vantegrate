'use server';

// ---------------------------------------------------------------------------
// admin/actions.ts — server actions backing the /admin/custom-objects panel.
//
// Each action:
//   - Validates the input shape (defensive — server actions accept JSON over
//     the wire and should never assume client-side validation has run).
//   - Delegates to customObjectsAdmin (server-only client).
//   - Returns a discriminated `{ ok: true, field }` or `{ ok: false, error }`
//     so the client can render the backend's code/message without throwing.
//
// Sever actions on Next 15+ are individually-encrypted RSC payloads; we do
// not need a CSRF token, but we DO still trust the JWT — the BFF proxy keeps
// the require-admin gate. Defense in depth: actions double-check `kind` is
// in the closed set before forwarding to the backend.
// ---------------------------------------------------------------------------

import {
  CustomObjectError,
  type FieldDefinition,
} from '@/custom/types/customObjects';
import {
  createFieldService,
  listAdminFieldsService,
  disableFieldService,
  restoreFieldService,
  disableObjectService,
  restoreObjectService,
} from '@/custom/lib/customObjectsAdmin';

const VALID_KINDS = new Set([
  'text',
  'number',
  'date',
  'boolean',
  'picklist',
  'lookup',
  'array',
  'image',
  'link',
]);

const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

export type ActionResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; error: string; code?: string };

function inputError(message: string, code = 'VALIDATION_ERROR'): ActionResult<never> {
  return { ok: false, error: message, code };
}

function actionErrorFromCaught(err: unknown): ActionResult<never> {
  if (err instanceof CustomObjectError) {
    return { ok: false, error: err.message, code: err.code };
  }
  if (err instanceof Error) {
    return { ok: false, error: err.message };
  }
  return { ok: false, error: 'Acción no completada.' };
}

export async function listAdminFieldsAction(input: {
  apiName: string;
}): Promise<ActionResult<FieldDefinition[]>> {
  if (typeof input?.apiName !== 'string' || input.apiName.trim().length === 0) {
    return inputError('Falta el objeto.');
  }
  try {
    const fields = await listAdminFieldsService(input.apiName);
    return { ok: true, value: fields };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}

export async function createFieldAction(input: {
  apiName: string;
  field: {
    apiName: string;
    label: string;
    kind: string;
    required?: boolean;
    isUnique?: boolean;
    defaultValue?: unknown;
    isIndexed?: boolean;
    displayOrder?: number;
    /** Lookup target (and other kind-specific options). */
    config?: Record<string, unknown>;
  };
}): Promise<ActionResult<FieldDefinition>> {
  const { apiName, field } = input;

  if (typeof apiName !== 'string' || apiName.trim().length === 0) {
    return inputError('Falta el objeto.');
  }
  if (typeof field.apiName !== 'string' || !API_NAME_RE.test(field.apiName.trim())) {
    return inputError(
      'El nombre del campo debe empezar con una letra y contener solo letras, números o guion bajo.',
    );
  }
  if (typeof field.label !== 'string' || field.label.trim().length === 0) {
    return inputError('La etiqueta es obligatoria.');
  }
  if (typeof field.kind !== 'string' || !VALID_KINDS.has(field.kind)) {
    return inputError('Tipo de campo no soportado.', 'UNKNOWN_FIELD_KIND');
  }
  if (field.kind === 'lookup') {
    const target =
      typeof field.config?.objectApiName === 'string'
        ? field.config.objectApiName.trim()
        : '';
    if (!target) {
      return inputError(
        'Los campos de búsqueda requieren un objeto relacionado.',
        'LOOKUP_TARGET_REQUIRED',
      );
    }
  }

  try {
    const created = await createFieldService(apiName, {
      apiName: field.apiName.trim(),
      label: field.label.trim(),
      kind: field.kind,
      required: field.required,
      isUnique: field.isUnique,
      defaultValue: field.defaultValue,
      isIndexed: field.isIndexed,
      displayOrder: field.displayOrder,
      config: field.config,
    });
    return { ok: true, value: created };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}

export async function disableFieldAction(input: {
  apiName: string;
  fieldId: string;
}): Promise<ActionResult> {
  const { apiName, fieldId } = input;
  if (typeof apiName !== 'string' || apiName.trim().length === 0) {
    return inputError('Falta el objeto.');
  }
  if (typeof fieldId !== 'string' || fieldId.trim().length === 0) {
    return inputError('Falta el campo.');
  }
  try {
    await disableFieldService(apiName, fieldId);
    return { ok: true, value: undefined };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}

export async function restoreFieldAction(input: {
  apiName: string;
  fieldId: string;
}): Promise<ActionResult> {
  const { apiName, fieldId } = input;
  if (typeof apiName !== 'string' || apiName.trim().length === 0) {
    return inputError('Falta el objeto.');
  }
  if (typeof fieldId !== 'string' || fieldId.trim().length === 0) {
    return inputError('Falta el campo.');
  }
  try {
    await restoreFieldService(apiName, fieldId);
    return { ok: true, value: undefined };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}

export async function disableObjectAction(input: {
  apiName: string;
}): Promise<ActionResult> {
  if (typeof input?.apiName !== 'string') {
    return inputError('Falta el objeto.');
  }
  try {
    await disableObjectService(input.apiName);
    return { ok: true, value: undefined };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}

export async function restoreObjectAction(input: {
  apiName: string;
}): Promise<ActionResult> {
  if (typeof input?.apiName !== 'string') {
    return inputError('Falta el objeto.');
  }
  try {
    await restoreObjectService(input.apiName);
    return { ok: true, value: undefined };
  } catch (err: unknown) {
    return actionErrorFromCaught(err);
  }
}
