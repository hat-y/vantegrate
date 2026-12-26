'use server';

// ---------------------------------------------------------------------------
// InlineEdit.actions.ts — single-field PATCH for InlineEditableFieldRow.
// ---------------------------------------------------------------------------

import { patchRecord } from '@/core/lib/customObjectsClient';
import { requireCapability } from '@/core/lib/permissions/requireCapability';
import { humanizeErrorCode } from '@/core/lib/errors/errorCopy';
import { userMessage } from '@/core/lib/errors/userError';
import { valueFromFormData } from '@/core/lib/registry/forms/formDataCoercion';
import {
  CustomObjectError,
  type FieldKind,
} from '@/core/types/customObjects';
import { rethrowNavigation } from './actionErrors';
import { permissionFailure } from './permissionFailure';

export type InlinePatchResult =
  | { kind: 'ok'; nextValue: unknown }
  | { kind: 'error'; code: string; message: string; issues?: unknown };

function coerceInlineValue(value: unknown, kind?: FieldKind): unknown {
  // An emptied number input hands over nothing: that clears the field.
  if (value === undefined && kind === 'number') return null;
  // An emptied box clears the field, as the window does.
  if (value === '') return null;
  if (typeof value === 'string') {
    return valueFromFormData(value, kind);
  }
  return value;
}

export async function inlinePatchRecordAction(input: {
  apiName: string;
  recordId: string;
  fieldApiName: string;
  value: unknown;
  fieldKind?: FieldKind;
}): Promise<InlinePatchResult> {
  const apiName = input.apiName?.trim() ?? '';
  const recordId = input.recordId?.trim() ?? '';
  const fieldApiName = input.fieldApiName?.trim() ?? '';

  if (!apiName || !recordId || !fieldApiName) {
    return {
      kind: 'error',
      code: 'VALIDATION_ERROR',
      message: humanizeErrorCode('VALIDATION_ERROR'),
    };
  }

  try {
    await requireCapability({
      apiName,
      capability: 'edit',
      fieldApiName,
    });
  } catch (error: unknown) {
    const unread = await permissionFailure();
    if (unread) return { kind: 'error', code: 'PERMISSIONS_UNAVAILABLE', message: unread };
    if (error instanceof CustomObjectError) {
      return {
        kind: 'error',
        code: error.code,
        message: humanizeErrorCode(error.code),
        issues: error.issues,
      };
    }
    return {
      kind: 'error',
      code: 'FORBIDDEN',
      message: humanizeErrorCode('FORBIDDEN'),
    };
  }

  const nextValue = coerceInlineValue(input.value, input.fieldKind);

  try {
    await patchRecord({
      apiName,
      recordId,
      data: { [fieldApiName]: nextValue },
    });
    return { kind: 'ok', nextValue };
  } catch (error: unknown) {
    rethrowNavigation(error);
    if (error instanceof CustomObjectError) {
      return {
        kind: 'error',
        code: error.code,
        // These refusals name what is wrong.
        message: ['DUPLICATE_SKU', 'INVALID_EMAIL', 'STOCK_ADJUST_REQUIRED', 'BUSY'].includes(error.code)
          ? userMessage(error, humanizeErrorCode(error.code))
          : humanizeErrorCode(error.code),
        issues: error.issues,
      };
    }
    return {
      kind: 'error',
      code: 'UNKNOWN',
      message: 'No se pudo guardar el cambio.',
    };
  }
}
