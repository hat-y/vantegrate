'use client';

// ---------------------------------------------------------------------------
// EntityForm.tsx — client-side form surface for metadata-driven records.
//
// EntityScreen owns server-side schema and record reads. This module only
// receives serializable data, manages field edits, and dispatches the server
// action through React 19's useActionState.
//
// Slide 5 of feat/entity-form-prod-readiness: when the form is rendered
// inside an EntityFormModal, the caller passes `inModal` and an optional
// `onSuccess` callback. The form then:
//   1. Sets the hidden `redirect` form field to 'false' so the server
//      action returns { kind: 'success', recordId } instead of
//      redirecting.
//   2. Detects the success state via useActionState and fires onSuccess
//      + (caller-driven close) in sequence.
//
// When `editModalTrigger` is set, the view-mode "Editar" button calls it
// instead of routing to ?mode=edit. When `editHref` is set, the button
// renders the legacy <Link>. Only one of the two is meaningful.
// ---------------------------------------------------------------------------

import { userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';
import {
  Fragment,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { submitEntityAction, type ActionState } from './EntityForm.actions';
import { defaultValueFor } from '@/core/lib/registry/fieldDefaults';
import {
  displayFieldLabel,
} from '@/core/lib/registry/entityLabels';
import FieldRenderer from './FieldRenderer';
import { useFieldAccess } from './PermissionProvider';
import {
  newOrderLineDraft,
  parseOrderLinesFromRecord,
  useExcludedFields,
  type OrderLineDraft,
} from '@/core/lib/registry/useExcludedFields';
import { recordPageExtension } from '@/core/lib/registry/entityExtensionKeys';
import { isTypedOnlyOnCreate, isWrittenByAction } from '@/core/lib/registry/recordLockedFields';
import { bySection } from '@/core/lib/registry/fieldSections';
import EntityExtension, { type EntityExtensionObjectKey } from './EntityExtension';
import { useEntityFormToasts } from './useEntityFormToasts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EntityFormMode = 'view' | 'edit' | 'create';

export interface EntityFormProps {
  /** Stable identifier of the custom object. */
  objectKey: string;
  /** URL slug used for navigation. */
  slug?: string;
  /** Record UUID — undefined for create mode. */
  recordId?: string;
  /** Surface mode. */
  mode: EntityFormMode;
  /** Schema fetched by the server screen. */
  fields: FieldDefinition[];
  /** Record fetched by the server screen, or null for create mode. */
  record: RecordEnvelope | null;
  /**
   * Optional href to the edit surface for the same record. When provided AND
   * the form is in `view` mode, an "Editar" link is rendered next to the
   * field list. Edit/create modes already own their own submit button and
   * should NOT receive this prop.
   */
  editHref?: string;
  /**
   * Optional callback fired when the form is in view mode. When provided,
   * the "Editar" entry point renders as a <button> that calls this
   * callback instead of a <Link> to editHref. The caller is responsible
   * for opening the modal. Mutually exclusive with editHref at the
   * consumer level (the caller passes one or the other).
   */
  editModalTrigger?: () => void;
  /**
   * Server-hydrated option list for `kind: 'lookup'` fields, keyed by
   * field.apiName. EntityScreen populates this once per page render; the
   * form just threads it through to FieldRenderer / LookupField.
   */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /**
   * When true, the form ships `redirect=false` in its hidden inputs so
   * the server action returns { kind: 'success', recordId } instead of
   * navigating. The form then fires `onSuccess` when it detects the
   * success state.
   */
  inModal?: boolean;
  /**
   * Fired when a submission completes successfully AND the form is
   * running inside a modal (`inModal=true`). Called with the new (or
   * existing) record id. The caller closes the modal in response; the
   * form does not auto-close.
   */
  onSuccess?: (recordId: string, values: Record<string, unknown>) => void;
  /**
   * Secondary dismiss for modal create/edit when actions render inside
   * the form (non-footer). Prefer ModalShell footer + formId instead.
   */
  onCancel?: () => void;
  /**
   * Stable id for the <form> element so external footer buttons can
   * submit via the HTML `form` attribute.
   */
  formId?: string;
  /** Notifies modal chrome when the server action is in flight. */
  onPendingChange?: (pending: boolean) => void;
  /** Notifies modal chrome when values diverge from initial values (FE-009). */
  onDirtyChange?: (dirty: boolean) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** By section and display order, as the record page shows them. */
function sortedFields(fields: FieldDefinition[]): FieldDefinition[] {
  return [...fields].sort(bySection);
}

/** Wide / heavy controls span the full modal row (avoid skinny cascade). */
function isFullWidthField(field: FieldDefinition): boolean {
  if (field.kind === 'image' || field.kind === 'array' || field.kind === 'lookup') {
    return true;
  }
  if (field.apiName === 'imageKeys' || field.apiName === 'images') return true;
  if (field.kind !== 'text') return false;
  const api = field.apiName.toLowerCase();
  if (/note|nota|desc|comment|observ|detail|detalle|direccion|address/.test(api)) {
    return true;
  }
  const max =
    field.config && typeof field.config === 'object'
      ? (field.config as { maxLength?: unknown }).maxLength
      : undefined;
  return typeof max === 'number' && max >= 200;
}

/** Build initial values map from record data + typed defaults. */
function buildInitialValues(
  fields: FieldDefinition[],
  record: RecordEnvelope | null,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const fromRecord = record?.data?.[field.apiName];
    // A default is what a new record starts with; one that exists keeps what it never had empty.
    values[field.apiName] =
      fromRecord != null && fromRecord !== ''
        ? fromRecord
        : defaultValueFor(record ? { ...field, defaultValue: null } : field);
  }
  return values;
}

function isDirty(
  current: Record<string, unknown>,
  initial: Record<string, unknown>,
): boolean {
  const keys = new Set([...Object.keys(current), ...Object.keys(initial)]);
  for (const key of keys) {
    if (current[key] !== initial[key]) {
      // Treat "" (default text) as the same as undefined for diff purposes.
      const a = current[key] === '' ? undefined : current[key];
      const b = initial[key] === '' ? undefined : initial[key];
      if (a !== b) return true;
    }
  }
  return false;
}

function formValue(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

function EntityFormField({
  field,
  locked,
  isEditing,
  mode,
  inModal,
  value,
  lookupOptions,
  onChange,
}: {
  field: FieldDefinition;
  locked: boolean;
  isEditing: boolean;
  mode: EntityFormMode;
  inModal: boolean;
  value: unknown;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  onChange: (next: unknown) => void;
}) {
  const fls = useFieldAccess(field.apiName);
  const canSee = fls.canRead || (mode === 'create' && fls.canCreate);
  if (!canSee) return null;

  const canWrite = mode === 'create' ? fls.canCreate : fls.canEdit && !locked;
  const fieldMode: EntityFormMode = isEditing && canWrite ? mode : 'view';
  const hint = isEditing ? field.help : null;

  return (
    <div
      className={[
        'flex flex-col items-stretch gap-1.5 text-left min-w-0',
        inModal && isFullWidthField(field) ? 'sm:col-span-2' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <label
        htmlFor={`field-${field.apiName}`}
        className="block w-full text-left text-sm font-semibold tracking-tight text-text-main"
      >
        {displayFieldLabel(field)}
        {field.required && canWrite ? (
          <span className="text-status-danger font-bold ml-1" aria-hidden="true">
            *
          </span>
        ) : null}
        {field.required && canWrite ? (
          <span className="sr-only"> (obligatorio)</span>
        ) : null}
      </label>
      {hint ? (
        <p
          id={`field-hint-${field.apiName}`}
          className="text-xs text-text-muted -mt-0.5"
        >
          {hint}
        </p>
      ) : null}
      <FieldRenderer
        field={field}
        value={value}
        mode={fieldMode}
        onChange={fieldMode === 'view' ? undefined : onChange}
        lookupOptions={lookupOptions}
      />
      {isEditing && canWrite ? (
        <input
          type="hidden"
          name={field.apiName}
          value={formValue(value)}
          readOnly
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Client component
// ---------------------------------------------------------------------------

export function EntityFormInner({
  objectKey,
  slug,
  recordId,
  mode,
  fields,
  record,
  editHref,
  editModalTrigger,
  lookupOptions,
  inModal = false,
  onSuccess,
  onCancel,
  formId,
  onPendingChange,
  onDirtyChange,
}: EntityFormProps) {
  const generatedFormId = useId();
  const resolvedFormId = formId ?? generatedFormId;
  const excludedFields = useExcludedFields(objectKey, fields);
  const ordered = sortedFields(fields).filter(
    (field) => !excludedFields.has(field.apiName) && !isWrittenByAction(field),
  );
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    buildInitialValues(ordered, record),
  );
  const [orderLines, setOrderLines] = useState<OrderLineDraft[]>(() =>
    excludedFields.has('productId')
      ? parseOrderLinesFromRecord(record?.data?.items)
      : [newOrderLineDraft()],
  );
  const initialState: ActionState = { kind: 'idle' };
  const [state, formAction, isPending] = useActionState(
    // A request that never reaches the server must not take the form (and what was typed) with it.
    async (previous: ActionState, data: FormData): Promise<ActionState> => {
      try {
        return await submitEntityAction(previous, data);
      } catch (err) {
        rethrowNavigation(err);
        return {
          kind: 'error',
          error: userMessage(err, 'No se pudo guardar. Revisá tu conexión e intentá de nuevo.'),
        };
      }
    },
    initialState,
  );
  const isEditing = mode === 'edit' || mode === 'create';
  const pageExtension = recordPageExtension(objectKey);
  // The refusal stays on its line until that line changes product.
  const [refused, setRefused] = useState<{ key: string; productId: string; message: string }>();
  const [seenState, setSeenState] = useState<ActionState>(state);
  if (seenState !== state) {
    setSeenState(state);
    const at = state.kind === 'error' ? state.line : undefined;
    const line = at && orderLines.filter((l) => l.productId.trim())[at.index];
    setRefused(line ? { key: line.key, productId: line.productId, message: at.message } : undefined);
  }
  const orderLineError = orderLines.some((l) => l.key === refused?.key && l.productId === refused.productId)
    ? refused
    : undefined;
  const toasts = useEntityFormToasts(objectKey);
  const lastSuccessRef = useRef<string | null>(null);
  const lastErrorRef = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    onPendingChange?.(isPending);
  }, [isPending, onPendingChange]);

  // Modal flow: when the server action returns { kind: 'success' }, fire
  // onSuccess so the caller can refresh data and close the modal. The
  // hook tracks the last-fired recordId to avoid duplicate fires when
  // the form re-renders (e.g. after a parent state update).
  useEffect(() => {
    if (!inModal) return;
    if (state.kind !== 'success') return;
    if (lastSuccessRef.current !== state.recordId) {
      lastSuccessRef.current = state.recordId;
      toasts.onSuccess();
    }
    onSuccess?.(state.recordId, values);
  }, [inModal, state, toasts, onSuccess, values]);

  // Non-modal flow: still emit a toast on success so the user gets feedback
  // before navigation. (On success, the server action redirects away.)
  useEffect(() => {
    if (inModal) return;
    if (state.kind !== 'success') return;
    if (lastSuccessRef.current !== state.recordId) {
      lastSuccessRef.current = state.recordId;
      toasts.onSuccess();
    }
  }, [inModal, state, toasts]);

  // FE-004: surface a toast in addition to the inline error banner.
  useEffect(() => {
    if (state.kind !== 'error') return;
    const key = `${state.error}|${state.issues?.length ?? 0}`;
    if (lastErrorRef.current === key) return;
    lastErrorRef.current = key;
    toasts.onError({
      code: 'ENTITY_FORM_ERROR',
      message: state.error,
    });
  }, [state, toasts]);

  // FE-008: scroll-to-error — focus + center-scroll the first invalid field.
  useEffect(() => {
    if (state.kind !== 'error') return;
    const firstIssue = state.issues?.[0];
    const targetField =
      firstIssue?.path ??
      ordered.find((f) => f.required && values[f.apiName] == null)?.apiName;
    if (!targetField || !formRef.current) return;
    const el = formRef.current.querySelector<HTMLElement>(
      `[data-field-apiname="${targetField}"]`,
    );
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [state, ordered, values]);

  function setField(apiName: string, next: unknown) {
    // The parent hears about it from the effect on `values`; an updater must not call out.
    setValues((current) => ({ ...current, [apiName]: next }));
  }

  // Build the initial-values snapshot once for the dirty comparison.
  // useState lazy init runs the factory exactly once on mount, avoiding
  // the "Cannot access refs during render" lint rule that the previous
  // useRef + if-null pattern tripped.
  const [initialValues] = useState<Record<string, unknown>>(() =>
    buildInitialValues(ordered, record),
  );
  useEffect(() => {
    onDirtyChange?.(isDirty(values, initialValues));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  const fieldsBlock = (
    <div className="space-y-4">
      {state.kind === 'error' ? (
        <div
          role="alert"
          className="bg-status-danger-soft border border-status-danger/30 text-status-danger px-4 py-2.5 rounded-md text-sm"
        >
          {state.error}
          {state.issues && state.issues.length > 0 ? (
            <ul className="mt-2 list-disc list-inside text-sm">
              {state.issues.map((issue, index) => (
                <li key={`${issue.path}-${index}`}>
                  {issue.path ? (
                    <>
                      <span className="font-medium">
                        {displayFieldLabel(
                          fields.find((f) => f.apiName === issue.path) ?? {
                            apiName: issue.path,
                            label: issue.path,
                          },
                        )}
                      </span>
                      : {issue.message}
                    </>
                  ) : (
                    issue.message
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div
        className={
          inModal
                            ? 'flex flex-col gap-y-3'
            : 'space-y-4'
        }
      >
        {ordered.map((field) => (
          <EntityFormField
            key={field.id}
            field={field}
            locked={isTypedOnlyOnCreate(field)}
            isEditing={isEditing}
            mode={mode}
            inModal={inModal}
            value={values[field.apiName]}
            lookupOptions={lookupOptions}
            onChange={(next) => setField(field.apiName, next)}
          />
        ))}
        {pageExtension && mode === 'edit' && recordId && record?.pictures ? (
          <div className="-mx-5 md:-mx-6">
            <EntityExtension
              objectKey={pageExtension}
              context="form"
              recordId={recordId}
              recordData={record.data}
              pictures={record.pictures}
            />
          </div>
        ) : null}
        {excludedFields.has('productId') && isEditing ? (
          <EntityExtension
            objectKey={objectKey as EntityExtensionObjectKey}
            context="form"
            orderLines={orderLines}
            onOrderLinesChange={setOrderLines}
            orderLineError={orderLineError}
            lookupOptions={lookupOptions}
            disabled={isPending}
          />
        ) : null}
      </div>
    </div>
  );

  const primarySubmit = (
    <button
      type="submit"
      disabled={isPending}
      data-testid="entity-form-submit"
      className="px-4 py-2 bg-primary text-white rounded text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
    >
      {mode === 'create' ? 'Crear' : 'Guardar cambios'}
    </button>
  );

  // Modal actions live in ModalShell footer (via form=formId). Keep an
  // inline action bar only for non-modal edit/create surfaces.
  const formContent = (
    <div className="space-y-4">
      {fieldsBlock}

      {isEditing && !inModal ? (
        <div className="pt-4 flex gap-3 justify-end">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={isPending}
              data-testid="entity-form-cancel"
              className="px-4 py-2 text-sm font-medium text-text-main rounded hover:bg-surface-alt transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
          ) : null}
          {primarySubmit}
        </div>
      ) : editModalTrigger ? (
        <div className="pt-4 flex gap-3">
          <button
            type="button"
            onClick={editModalTrigger}
            className="px-4 py-2 bg-primary text-white rounded text-sm font-medium hover:bg-primary/90 transition-colors"
            data-testid="entity-form-edit-button"
          >
            Editar
          </button>
        </div>
      ) : editHref ? (
        <div className="pt-4 flex gap-3">
          <Link
            href={editHref}
            className="px-4 py-2 bg-primary text-white rounded text-sm font-medium hover:bg-primary/90 transition-colors"
          >
            Editar
          </Link>
        </div>
      ) : null}
    </div>
  );

  if (!isEditing) return formContent;

  return (
    <form
      id={resolvedFormId}
      ref={formRef}
      action={formAction}
      aria-busy={isPending}
      className="text-left"
    >
      <input type="hidden" name="objectKey" value={objectKey} />
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="mode" value={mode} />
      {/* Slide 5: the modal caller sets this to 'false' so the action
          returns { kind: 'success', recordId } instead of redirecting. */}
      {inModal ? (
        <input type="hidden" name="redirect" value="false" />
      ) : null}
      {recordId ? <input type="hidden" name="recordId" value={recordId} /> : null}
      {ordered.map((field) => (
        <Fragment key={field.id}>
          <input
            type="hidden"
            name={`kind-${field.apiName}`}
            value={field.kind}
          />
          <input
            type="hidden"
            name={`label-${field.apiName}`}
            value={displayFieldLabel(field)}
          />
        </Fragment>
      ))}
      {formContent}
    </form>
  );
}

// Data fetching is deliberately lifted to EntityScreen. The default export is
// a thin boundary that keeps existing imports stable while delegating to the
// hook-bearing client component above.
export default function EntityFormServer({ slug, ...props }: EntityFormProps) {
  return <EntityFormInner {...props} slug={slug} />;
}