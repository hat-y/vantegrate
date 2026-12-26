'use server';

import { redirect } from 'next/navigation';
import {
  createRecord,
  patchRecord,
} from '@/core/lib/customObjectsClient';

import { CustomObjectError } from '@/core/types/customObjects';
import { requireCapability } from '@/core/lib/permissions/requireCapability';
import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';
import { humanizeErrorCode, humanizeIssue } from '@/core/lib/errors/errorCopy';
import { answerLost, userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';
import { permissionFailure } from './permissionFailure';
import { CLEARED } from './formCleared';
import { LOST_SAVE, NEEDS_ADMIN } from './formWords';
import { valueFromFormData } from '@/core/lib/registry/forms/formDataCoercion';
import type {
  FieldDefinition,
  FieldKind,
} from '@/core/types/customObjects';

export type ValidationIssue = {
  /** The label of the field once it is shown to a person. */
  path: string;
  message: string;
  /** Its api name, to take the person to it. */
  field?: string;
};

export type ActionState =
  | { kind: 'idle' }
  | { kind: 'success'; recordId: string }
  | {
      kind: 'error';
      error: string;
      issues?: ValidationIssue[];
      /** A create whose answer was lost: it may exist. */
      lost?: boolean;
      /** The field a refusal without issues is about. */
      field?: string;
      /** A refusal of one order line, by its position among the lines sent. */
      line?: {
        index: number;
        message: string;
        /** The message goes after the name of the line's product. */
        named?: boolean;
      };
    };

type SubmitMode = 'edit' | 'create';

/** Refusals whose server message names what is wrong. */
const SAYS_WHY: ReadonlySet<string> = new Set([
  'DUPLICATE_SKU',
  'INVALID_EMAIL',
  'STOCK_ADJUST_REQUIRED',
  'BUSY',
]);

const ORDER_OBJECT_API_NAME = 'Order';
const ORDER_LINES_KEY = 'items';
const SUBMIT_METADATA = new Set(['objectKey', 'slug', 'recordId', 'mode', 'redirect', CLEARED]);

/** `email`, `data.email` and `/data/email` all name the field `email`. */
const fieldOf = (pointer: string | undefined) => pointer?.split(/[./]/).filter(Boolean).pop();

function displayIssue(
  issue: ValidationIssue,
  fields: FieldDefinition[],
): ValidationIssue {
  const copy = humanizeIssue(issue, fields);
  if (!issue.path) return { path: '', message: copy };

  const apiName = fieldOf(issue.path) ?? issue.path;
  const label = fields.find((field) => field.apiName === apiName)?.label;
  // What has no label is nothing a person knows: its path is never said.
  if (!label) return { path: '', message: copy.slice(issue.path.length + 2) };
  return {
    path: label,
    message: copy.slice(label.length + 2),
    field: apiName,
  };
}

/** A refusal of one line of a new order: `items/{i}/productId` or `qty`, with its reason. */
function lineRefusal(error: CustomObjectError): ActionState | undefined {
  const issues = Array.isArray(error.issues) ? (error.issues as ValidationIssue[]) : [];
  const at = /^(\d+)\/(productId|qty)$/.exec(issues[0]?.path ?? '');
  if (!at) return undefined;
  const why =
    error.code === 'PRODUCT_NOT_FOUND'
      ? { message: 'ya no existe. Sacalo del pedido.', named: true }
      : at[2] === 'qty'
        ? { message: 'La cantidad es demasiado grande.' }
        : { message: humanizeErrorCode(error.code) };
  return { kind: 'error', error: 'Revisá los productos marcados.', line: { index: Number(at[1]), ...why } };
}

function errorState(error: unknown, fields?: FieldDefinition[], sent?: ReadonlySet<string>): ActionState {
  if (error instanceof CustomObjectError && error.code === 'FIELD_PERMISSION' && sent) {
    const issues = Array.isArray(error.issues) ? (error.issues as ValidationIssue[]) : [];
    // Refused over a field nobody wrote: the record needs it and this person cannot give it.
    if (issues.some((issue) => !sent.has(fieldOf(issue.path) ?? ''))) return { kind: 'error', error: NEEDS_ADMIN };
  }
  if (error instanceof CustomObjectError && error.code === 'ORDER_CURRENCY_MISMATCH') {
    // The pointer is `/items/{i}/productId`: it belongs to a line, not to a field of the order.
    const issues = Array.isArray(error.issues) ? (error.issues as ValidationIssue[]) : [];
    const index = Number.parseInt(issues[0]?.path ?? '', 10);
    const message = humanizeErrorCode(error.code);
    return { kind: 'error', error: message, ...(Number.isNaN(index) ? {} : { line: { index, message } }) };
  }
  const line = error instanceof CustomObjectError ? lineRefusal(error) : undefined;
  if (line) return line;
  if (error instanceof CustomObjectError && SAYS_WHY.has(error.code)) {
    const issues = Array.isArray(error.issues) ? (error.issues as ValidationIssue[]) : [];
    const field = fieldOf(issues[0]?.path);
    return { kind: 'error', error: userMessage(error, humanizeErrorCode(error.code)), ...(field ? { field } : {}) };
  }
  if (error instanceof CustomObjectError) {
    const rawIssues = Array.isArray(error.issues)
      ? (error.issues as ValidationIssue[])
      : undefined;
    return {
      kind: 'error',
      error: humanizeErrorCode(error.code),
      issues:
        rawIssues && fields && fields.length > 0
          ? rawIssues.map((issue) => displayIssue(issue, fields))
          : rawIssues,
    };
  }

  return {
    kind: 'error',
    error: userMessage(error, 'Error desconocido al guardar.'),
  };
}

/**
 * Build an apiName -> FieldKind map from a fields list. Missing/duplicate
 * apiNames are tolerated: last write wins, same as the JS Map contract.
 */
function buildKindMap(fields: readonly FieldDefinition[] | undefined): Map<string, FieldKind> {
  const map = new Map<string, FieldKind>();
  if (!fields) return map;
  for (const field of fields) {
    map.set(field.apiName, field.kind);
  }
  return map;
}

/** Build an apiName -> FieldDefinition label map from the schema metadata. */
function buildLabelMap(fields: readonly FieldDefinition[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!fields) return map;
  for (const field of fields) {
    map.set(field.apiName, field.label);
  }
  return map;
}

/**
 * Add the label-only metadata shipped by EntityForm to the fields used for
 * issue copy. Existing caller-supplied definitions take precedence.
 */
function buildIssueFields(
  fields: readonly FieldDefinition[] | undefined,
  labels: Map<string, string>,
): FieldDefinition[] {
  const result = fields ? [...fields] : [];
  const knownApiNames = new Set(result.map((field) => field.apiName));
  for (const [apiName, label] of labels) {
    if (knownApiNames.has(apiName)) continue;
    result.push({ apiName, label } as FieldDefinition);
  }
  return result;
}

/**
 * Persist an entity form submission and navigate back to its entity surface.
 * The entity context is carried by hidden form fields so the action can keep
 * the React 19 useActionState signature.
 *
 * The `fields` parameter is the metadata-driven schema used to coerce each
 * form value to its expected JS shape before the data plane sees it. When
 * the caller does not pass it (legacy call sites, ad-hoc consumers), every
 * value is treated as a string.
 */
export async function submitEntityAction(
  prev: ActionState,
  formData: FormData,
  fields?: FieldDefinition[],
): Promise<ActionState> {
  void prev;

  const rawObjectKey = formData.get('objectKey');
  const rawRecordId = formData.get('recordId');
  const rawSlug = formData.get('slug');
  const rawMode = formData.get('mode');
  const rawRedirect = formData.get('redirect');

  const objectKey = typeof rawObjectKey === 'string' ? rawObjectKey.trim() : '';
  const recordId = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
  const slug = typeof rawSlug === 'string' ? rawSlug.trim() : '';
  const mode: SubmitMode | null = rawMode === 'edit' || rawMode === 'create' ? rawMode : null;
  // The redirect flag defaults to 'true' to preserve the existing
  // (non-modal) submit-and-navigate behaviour. The modal caller sets
  // it to 'false' to opt into the success-state path so the form
  // itself can run onSuccess + onClose in sequence.
  const shouldRedirect = rawRedirect !== 'false';

  if (!objectKey) {
    return { kind: 'error', error: 'No se pudo guardar: falta el tipo de registro. Recargá la página.' };
  }
  if (!slug) {
    return { kind: 'error', error: 'No se pudo guardar: falta la sección. Recargá la página.' };
  }
  if (!mode) {
    return { kind: 'error', error: 'No se pudo guardar el formulario. Recargá la página.' };
  }
  if (mode === 'edit' && !recordId) {
    return { kind: 'error', error: 'No se pudo guardar: falta el registro. Recargá la página.' };
  }

  // Two sources of kind metadata: (1) the caller-supplied `fields` argument
  // (preferred, used by tests and any future programmatic caller), and (2) the
  // form's hidden `kind-{apiName}` inputs (used by the production EntityForm
  // because useActionState's call signature is fixed at (prev, formData)).
  const kindByApiName = buildKindMap(fields);
  const labelByApiName = buildLabelMap(fields);
  for (const [key, value] of formData.entries()) {
    if (key.startsWith('kind-')) {
      const apiName = key.slice('kind-'.length);
      if (typeof value === 'string' && value.length > 0 && !kindByApiName.has(apiName)) {
        kindByApiName.set(apiName, value as FieldKind);
      }
      continue;
    }
    if (key.startsWith('label-')) {
      const apiName = key.slice('label-'.length);
      if (typeof value === 'string' && value.length > 0 && !labelByApiName.has(apiName)) {
        labelByApiName.set(apiName, value);
      }
    }
  }
  const issueFields = buildIssueFields(fields, labelByApiName);

  const data: Record<string, unknown> = {};
  for (const [key, value] of formData.entries()) {
    if (SUBMIT_METADATA.has(key)) continue;
    if (key.startsWith('kind-') || key.startsWith('label-')) continue;
    const kind = kindByApiName.get(key);
    // A new record says nothing of an empty number: the server's default applies, if it has one.
    if (mode === 'create' && kind === 'number' && typeof value === 'string' && !value.trim()) continue;
    data[key] = valueFromFormData(value, kind);
  }

  // Emptied on purpose: nothing is stored, not an empty text nor the default again.
  for (const name of formData.getAll(CLEARED)) data[String(name)] = null;

  let grants: readonly string[] = [];
  try {
    const gate = await requireCapability({
      apiName: objectKey,
      capability: mode === 'create' ? 'create' : 'edit',
    });
    grants = gate.grants;
  } catch (error: unknown) {
    const unread = await permissionFailure();
    return unread ? { kind: 'error', error: unread } : errorState(error, issueFields);
  }

  // `items` on Order is the line-items payload from OrderLineItemsEditor, not an object
  // field: it has no FLS row and is governed by the order create capability (checked
  // above); Rust validates the lines itself. Real fields (declared by the schema / kind-*
  // inputs) are never exempt.
  const isOrderLines = (key: string) =>
    objectKey === ORDER_OBJECT_API_NAME &&
    key === ORDER_LINES_KEY &&
    !kindByApiName.has(key) &&
    !(fields ?? []).some((f) => f.apiName === key);
  // The server also asks edit on every required field a create leaves without a default.
  const written = Object.keys(data).filter((key) => !isOrderLines(key));
  const checked =
    mode === 'create'
      ? [
          ...written,
          ...(fields ?? [])
            .filter(
              (f) =>
                f.required &&
                (f.defaultValue === null || f.defaultValue === undefined) &&
                !written.includes(f.apiName),
            )
            .map((f) => f.apiName),
        ]
      : written;
  for (const key of checked) {
    const fls = fieldCapabilitiesFromGrants(objectKey, key, grants);
    const allowed = mode === 'create' ? fls.canCreate : fls.canEdit;
    if (!allowed) {
      if (!written.includes(key)) return { kind: 'error', error: NEEDS_ADMIN };
      return {
        kind: 'error',
        error: humanizeErrorCode('FIELD_PERMISSION'),
        issues: [{ path: labelByApiName.get(key) ?? key, message: 'No tenés permiso para editar este campo.' }],
      };
    }
  }

  // Slice 4 of feat/entity-form-prod-readiness: capture the create
  // response so we can land the user on the NEW record page (with
  // ?fresh=1) instead of dropping them back on the list. Edit mode
  // already has the id from the form, so it does not need the response.

  // An order is of a client: without that field in the window, this person cannot give one.
  const sentByForm = [...formData.keys()].some((key) => key.startsWith('kind-'));
  if (mode === 'create' && objectKey === ORDER_OBJECT_API_NAME && sentByForm && !formData.has('kind-customerId')) {
    return { kind: 'error', error: NEEDS_ADMIN };
  }

  let createdRecordId: string | null = null;
  try {
    if (mode === 'edit') {
      await patchRecord({
        apiName: objectKey,
        recordId,
        data,
      });
    } else {
      const created = await createRecord({
        apiName: objectKey,
        data,
      });
      // Backend always returns a RecordEnvelope with an id. If it does
      // not, fall through with null and surface a deterministic error
      // rather than redirecting to /<slug>/undefined.
      createdRecordId = created?.id ?? null;
    }
  } catch (error: unknown) {
    rethrowNavigation(error);
    if (mode === 'create' && answerLost(error)) return { kind: 'error', error: LOST_SAVE, lost: true };
    return errorState(error, issueFields, mode === 'create' ? new Set(Object.keys(data)) : undefined);
  }

  if (mode === 'create' && !createdRecordId) {
    return {
      kind: 'error',
      error: LOST_SAVE,
      lost: true,
    };
  }

  // ?fresh=1 is consumed by EntitySuccessBanner on the next render —
  // the banner renders above the form/extension, then calls
  // router.replace(pathname) so a reload does not re-show it.
  //
  // Slide 5 of feat/entity-form-prod-readiness: the modal caller sets
  // `redirect=false` to opt into the success-state path so it can run
  // onSuccess(newId) + onClose() in sequence without leaving the page.
  // For create mode the new id is the createRecord response; for edit
  // mode it is the existing recordId from the form. The default
  // (shouldRedirect === true) preserves the legacy redirect flow so
  // existing tests and the no-modal fallback path are unchanged.
  const successRecordId =
    mode === 'create' ? (createdRecordId as string) : recordId;

  if (!shouldRedirect) {
    return { kind: 'success', recordId: successRecordId };
  }

  const redirectTo =
    mode === 'create'
      ? `/sellium/${slug}/${encodeURIComponent(createdRecordId!)}?fresh=1`
      : `/sellium/${slug}/${encodeURIComponent(recordId)}?fresh=1`;

  redirect(redirectTo);

  // `redirect` never returns in Next.js. Keeping a tagged fallback makes the
  // action deterministic when a test double replaces redirect with a no-op.
  return { kind: 'idle' };
}
