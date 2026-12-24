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
  startTransition,
  useActionState,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { submitEntityAction, type ActionState } from './EntityForm.actions';
import { CLEARED } from './formCleared';
import { LOST_SAVE, NEEDS_ADMIN } from './formWords';
import { defaultValueFor } from '@/core/lib/registry/fieldDefaults';
import {
  displayFieldLabel,
} from '@/core/lib/registry/entityLabels';
import FieldRenderer from './FieldRenderer';
import { fieldAccessFromContext, useFieldAccess, useOptionalPermissions } from './PermissionProvider';
import { createLayout, editLayout, isInNoForm, spanOf } from '@/core/lib/registry/formLayout';
import { picklistOptionsFromField } from '@/core/lib/registry/picklistLabels';
import { isMoneyCents } from '@/core/lib/registry/defaultListColumns';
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
  /** Whether the last create may have been done, its answer lost. */
  onLostAnswer?: (lost: boolean) => void;
  /** In a window: saving with nothing changed, so there is nothing to send. */
  onUnchanged?: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** By section and display order, as the record page shows them. */
function sortedFields(fields: FieldDefinition[]): FieldDefinition[] {
  return [...fields].sort(bySection);
}

/** Two options asked up front are chosen with one press, so both are in sight. */
function isEitherOr(field: FieldDefinition): boolean {
  return (
    field.kind === 'picklist' && field.askOnCreate === true && picklistOptionsFromField(field).length === 2
  );
}

/** The place of an order's lines among the fields that can be wrong. */
const LINES = 'items';

/** The lines as they would be sent, to tell whether anything was typed. */
const linesSaid = (lines: OrderLineDraft[]) =>
  JSON.stringify(
    lines.filter((line) => line.productId.trim()).map((line) => [line.productId.trim(), line.qty]),
  );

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
    // A new record starts on the first of two options, which is in sight.
    if (!record && isEitherOr(field) && !values[field.apiName]) {
      values[field.apiName] = picklistOptionsFromField(field)[0].value;
    }
  }
  return values;
}

/** Nothing written, however a widget says it. */
const isBlank = (value: unknown) => value === '' || value === null || value === undefined;

/** The same value of a field: what a record never had and an emptied box are one. */
function isSame(a: unknown, b: unknown): boolean {
  return a === b || (isBlank(a) && isBlank(b)) || JSON.stringify(a) === JSON.stringify(b);
}

function isDirty(
  current: Record<string, unknown>,
  initial: Record<string, unknown>,
): boolean {
  const keys = new Set([...Object.keys(current), ...Object.keys(initial)]);
  return [...keys].some((key) => !isSame(current[key], initial[key]));
}

function formValue(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

/** Room for a paragraph: written on two lines, where Enter starts another. */
function isLongText(field: FieldDefinition): boolean {
  const max = (field.config as { maxLength?: unknown } | null)?.maxLength;
  return field.kind === 'text' && typeof max === 'number' && max >= 500;
}

const EMPTY = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());

const needsChoosing = (field: FieldDefinition) => field.kind === 'picklist' || field.kind === 'lookup';

// By the width of the window, not of the screen: in one of 600 px nothing is narrower than half,
// or a currency or a province would be cut.
const SPANS: Readonly<Record<number, string>> = {
  2: 'sm:col-span-6 @2xl:col-span-2',
  3: 'sm:col-span-6 @2xl:col-span-3',
  4: 'sm:col-span-6 @2xl:col-span-4',
  5: 'sm:col-span-6 @2xl:col-span-5',
  6: 'sm:col-span-6',
  12: 'sm:col-span-12',
};

const CURRENCY_SIGNS: Readonly<Record<string, string>> = { ARS: '$', USD: 'US$', EUR: '€', BRL: 'R$' };

function EntityFormField({
  field,
  locked,
  isEditing,
  mode,
  span,
  value,
  currency,
  error,
  autoFocus,
  quietHelp,
  extra,
  lookupOptions,
  onChange,
}: {
  field: FieldDefinition;
  locked: boolean;
  isEditing: boolean;
  mode: EntityFormMode;
  span: number;
  value: unknown;
  currency?: string;
  error?: string;
  autoFocus?: boolean;
  /** The field already has something in it: its hint is only read aloud. */
  quietHelp?: boolean;
  /** An action beside a value that is not typed. */
  extra?: ReactNode;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  onChange: (next: unknown) => void;
}) {
  const fls = useFieldAccess(field.apiName);
  const canSee = fls.canRead || (mode === 'create' && fls.canCreate);
  const box = useRef<HTMLDivElement>(null);
  const canWrite = mode === 'create' ? fls.canCreate : fls.canEdit && !locked;
  const fieldMode: EntityFormMode = isEditing && canWrite ? mode : 'view';
  const id = `field-${field.apiName}`;
  const help = isEditing ? field.help : null;

  // The window starts in this field, and its control says so to the dialog.
  useLayoutEffect(() => {
    if (!autoFocus) return;
    box.current?.querySelector('input:not([type="hidden"]), select, textarea')?.setAttribute('data-autofocus', '');
  }, [autoFocus]);

  if (!canSee) return null;

  const label = displayFieldLabel(field);
  const labelText = (
    <>
      {label}
      {field.required && canWrite ? (
        <>
          <span className="ml-1 text-status-danger" aria-hidden="true">
            *
          </span>
          <span className="sr-only"> (obligatorio)</span>
        </>
      ) : null}
    </>
  );
  const eitherOr = fieldMode !== 'view' && isEitherOr(field);
  const sign =
    fieldMode !== 'view' && isMoneyCents(field) ? (CURRENCY_SIGNS[currency ?? ''] ?? currency) : undefined;
  // The other widgets draw their own message under themselves.
  const control = fieldMode !== 'view' && isLongText(field) ? (
    <>
      <textarea
        id={id}
        rows={2}
        maxLength={(field.config as { maxLength?: number }).maxLength}
        value={String(value ?? '')}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `field-error-${field.apiName}` : undefined}
        className="block w-full resize-y rounded-lg border bg-surface px-3 py-2 text-text-main focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
      />
      {error ? (
        <p id={`field-error-${field.apiName}`} role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
    </>
  ) : eitherOr ? (
    <div role="radiogroup" aria-label={label} className="flex rounded-lg bg-surface-alt p-1">
      {picklistOptionsFromField(field).map((option) => (
        <label
          key={option.value}
          className="relative flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md text-base font-semibold has-checked:bg-surface has-checked:text-primary has-checked:shadow-card has-focus-visible:ring-2 has-focus-visible:ring-primary sm:min-h-8"
        >
          <input
            type="radio"
            className="absolute inset-0 cursor-pointer opacity-0"
            name={`choice-${field.apiName}`}
            // Of no form: what is sent is the hidden input of the field.
            form=""
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </div>
  ) : (
    <FieldRenderer
      field={field}
      value={value}
      mode={fieldMode}
      onChange={fieldMode === 'view' ? undefined : onChange}
      lookupOptions={lookupOptions}
      error={error}
    />
  );

  return (
    <div
      ref={box}
      className={`flex min-w-0 flex-col items-stretch gap-1 text-left ${SPANS[span] ?? SPANS[12]}`}
      data-form-field={field.apiName}
    >
      {eitherOr ? (
        <span className="text-sm font-semibold text-text-main">{labelText}</span>
      ) : (
        <label htmlFor={id} className="block text-sm font-semibold text-text-main">
          {labelText}
        </label>
      )}
      {sign ? (
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-2.5 text-base text-text-muted sm:top-2" aria-hidden="true">
            {sign}
          </span>
          <div className={sign.length > 1 ? '[&_input]:pl-12' : '[&_input]:pl-7'}>{control}</div>
        </div>
      ) : extra ? (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 text-base sm:min-h-10">
          {control}
          {extra}
        </div>
      ) : fieldMode === 'view' ? (
        <div className="flex min-h-11 items-center text-base sm:min-h-10">{control}</div>
      ) : (
        control
      )}
      {help ? (
        <p id={`field-help-${field.apiName}`} className={quietHelp ? 'sr-only' : 'text-sm text-text-muted'}>
          {help}
        </p>
      ) : null}
      {isEditing && canWrite ? (
        <input type="hidden" name={field.apiName} value={formValue(value)} readOnly />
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
  onUnchanged,
  onLostAnswer,
}: EntityFormProps) {
  const generatedFormId = useId();
  const resolvedFormId = formId ?? generatedFormId;
  const excludedFields = useExcludedFields(objectKey, fields);
  const isEditing = mode === 'edit' || mode === 'create';
  const permissions = useOptionalPermissions();
  const ordered = sortedFields(fields).filter(
    (field) =>
      !excludedFields.has(field.apiName) && !(isEditing ? isInNoForm(field) : isWrittenByAction(field)),
  );
  // Lines are typed when the order is made; afterwards they change in its record.
  const hasLines = excludedFields.has('productId') && mode === 'create';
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
        // The browser lost the server action: what it did is unknown.
        if (data.get('mode') === 'create') return { kind: 'error', error: LOST_SAVE, lost: true };
        return {
          kind: 'error',
          error: userMessage(err, 'No se pudo guardar. Revisá tu conexión e intentá de nuevo.'),
        };
      }
    },
    initialState,
  );
  const pageExtension = recordPageExtension(objectKey);
  // The refusal stays on its line until that line changes product.
  const [refused, setRefused] = useState<{ key: string; productId: string; message: string; named?: boolean }>();
  const [seenState, setSeenState] = useState<ActionState>(state);
  if (seenState !== state) {
    setSeenState(state);
    const at = state.kind === 'error' ? state.line : undefined;
    const line = at && orderLines.filter((l) => l.productId.trim())[at.index];
    setRefused(line ? { key: line.key, productId: line.productId, message: at.message, named: at.named } : undefined);
  }
  const orderLineError = orderLines.some((l) => l.key === refused?.key && l.productId === refused.productId)
    ? refused
    : undefined;
  // What a field says is wrong with it; it goes once the person changes it.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<{ field: string }>();
  const [answered, setAnswered] = useState<ActionState>(state);
  if (answered !== state) {
    setAnswered(state);
    if (state.kind === 'error') {
      const found: Record<string, string> = {};
      for (const issue of state.issues ?? []) if (issue.field) found[issue.field] = issue.message;
      if (state.field) found[state.field] = state.error;
      setFieldErrors(found);
      const first = Object.keys(found)[0];
      if (first) setFailed({ field: first });
    }
  }
  const [moreOpen, setMoreOpen] = useState(false);
  // One save at a time, however fast the presses.
  const sending = useRef(false);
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

  const lost = state.kind === 'error' && Boolean(state.lost);
  useEffect(() => {
    onLostAnswer?.(lost);
  }, [lost, onLostAnswer]);

  // Where the person was typing: a refusal of the whole save gives the focus back to it.
  const lastFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    sending.current = false;
    if (state.kind !== 'error' || state.field || state.line || state.issues?.some((i) => i.field)) return;
    lastFocused.current?.focus();
  }, [state]);

  // FE-004: surface a toast in addition to the inline error banner.
  useEffect(() => {
    // A lost answer is not «could not save»: the window says what it is.
    if (state.kind !== 'error' || state.lost) return;
    const key = `${state.error}|${state.issues?.length ?? 0}`;
    if (lastErrorRef.current === key) return;
    lastErrorRef.current = key;
    toasts.onError({
      code: 'ENTITY_FORM_ERROR',
      message: state.error,
    });
  }, [state, toasts]);

  const goTo = (name: string) => {
    const box = formRef.current?.querySelector<HTMLElement>(`[data-form-field="${name}"]`);
    const control = box?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea');
    if (control) focusControl(control);
  };

  const focusControl = (control: HTMLElement) => {
    const hidden = control.closest('details');
    if (hidden && !hidden.open) {
      hidden.open = true;
      setMoreOpen(true);
    }
    control.focus({ preventScroll: true });
    control.scrollIntoView?.({ block: 'center' });
  };

  // FE-008: an error takes the person to its field.
  useEffect(() => {
    if (failed) goTo(failed.field);
  }, [failed]);

  function setField(apiName: string, next: unknown) {
    // The parent hears about it from the effect on `values`; an updater must not call out.
    setValues((current) => ({ ...current, [apiName]: next }));
    setFieldErrors((current) =>
      current[apiName] ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== apiName)) : current,
    );
  }

  // Build the initial-values snapshot once for the dirty comparison.
  // useState lazy init runs the factory exactly once on mount, avoiding
  // the "Cannot access refs during render" lint rule that the previous
  // useRef + if-null pattern tripped.
  const [initialValues] = useState<Record<string, unknown>>(() =>
    buildInitialValues(ordered, record),
  );
  const [initialLines] = useState(() => linesSaid(orderLines));
  const linesChanged = hasLines && linesSaid(orderLines) !== initialLines;
  useEffect(() => {
    onDirtyChange?.(linesChanged || isDirty(values, initialValues));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, linesChanged]);

  const writable = (field: FieldDefinition) => {
    const access = fieldAccessFromContext(permissions, field.apiName);
    return mode === 'create' ? access.canCreate : access.canEdit && !isTypedOnlyOnCreate(field);
  };
  const readable = (field: FieldDefinition) => fieldAccessFromContext(permissions, field.apiName).canRead;

  // What a new record needs and this person cannot write is said before they fill the rest.
  const blocked =
    mode === 'create' &&
    ordered.some(
      (field) => field.required && (field.defaultValue == null || field.defaultValue === '') && !writable(field),
    );

  /** What the server would refuse as missing is said before asking it. */
  function missing(): Record<string, string> {
    const found: Record<string, string> = {};
    for (const field of ordered) {
      if (!field.required || !writable(field) || !EMPTY(values[field.apiName])) continue;
      const label = displayFieldLabel(field);
      found[field.apiName] = needsChoosing(field) ? `Elegí «${label}».` : `Completá «${label}».`;
    }
    if (hasLines && linesSaid(orderLines) === '[]') found[LINES] = 'Agregá al menos un producto.';
    return found;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    // A widget with something left to solve says it itself.
    const stuck = event.currentTarget.querySelector<HTMLElement>('[data-problem]');
    if (stuck) {
      focusControl(stuck);
      return;
    }
    const found = missing();
    setFieldErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      setFailed({ field: first });
      return;
    }
    const data = new FormData(event.currentTarget);
    // Only what the person changed travels, so what somebody else saved meanwhile is kept. What
    // was emptied on purpose is said, to be stored as nothing.
    let said = 0;
    for (const field of ordered) {
      if (!data.has(field.apiName)) continue;
      const now = values[field.apiName];
      const was = initialValues[field.apiName];
      const untouched = mode === 'edit' ? isSame(now, was) : isBlank(now) && isBlank(was);
      if (!untouched && isBlank(now)) data.append(CLEARED, field.apiName);
      if (untouched) data.delete(field.apiName);
      else said += 1;
    }
    if (mode === 'edit' && said === 0 && inModal) {
      onUnchanged?.();
      return;
    }
    sending.current = true;
    startTransition(() => formAction(data));
  }

  /** Enter goes to the next field; the last one to the button that saves. */
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    const target = event.target as HTMLInputElement;
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (!target.matches('input:not([type="file"], [type="submit"], [type="button"]), select')) return;
    event.preventDefault();
    const fieldsInSight = [
      ...event.currentTarget.querySelectorAll<HTMLInputElement>(
        'input:not([type="hidden"], [type="file"], [disabled]), select:not([disabled]), textarea:not([disabled])',
      ),
    ].filter((el) => !el.closest('details:not([open])') && (el.type !== 'radio' || el.checked || el === target));
    const next = fieldsInSight[fieldsInSight.indexOf(target) + 1];
    if (next) next.focus();
    else document.querySelector<HTMLElement>(`[form="${resolvedFormId}"][type="submit"]`)?.focus();
  }

  const layout =
    mode === 'create'
      ? createLayout(
          ordered.filter(writable),
          new Set(Object.keys(record?.data ?? {})),
        )
      : null;
  const sections = layout ? [] : editLayout(ordered.filter((f) => readable(f)));
  const firstField = (layout ? layout.top : sections.flatMap((group) => group.fields)).find(
    (field) => writable(field) && !isEitherOr(field),
  )?.apiName;
  const currency = String(values.currency ?? record?.data?.currency ?? '');

  const renderField = (field: FieldDefinition, span: number) => (
    <EntityFormField
      key={field.id}
      field={field}
      locked={isTypedOnlyOnCreate(field)}
      isEditing={isEditing}
      mode={mode}
      span={span}
      // What an action changed while the window is open is read from the record.
      value={mode === 'edit' && isTypedOnlyOnCreate(field) ? record?.data?.[field.apiName] : values[field.apiName]}
      currency={currency}
      error={fieldErrors[field.apiName]}
      autoFocus={field.apiName === firstField}
      // A record being edited is already understood; a new one says what each empty field is for.
      quietHelp={mode === 'edit' || !EMPTY(initialValues[field.apiName])}
      extra={
        mode === 'edit' && isTypedOnlyOnCreate(field) && pageExtension && recordId ? (
          <EntityExtension objectKey={pageExtension} context="field" recordId={recordId} recordData={record?.data} />
        ) : null
      }
      lookupOptions={lookupOptions}
      onChange={(next) => setField(field.apiName, next)}
    />
  );
  const grid = (list: FieldDefinition[], span: (field: FieldDefinition) => number) => (
    <div className="@container grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-12">
      {list.map((field) => renderField(field, span(field)))}
    </div>
  );
  const heading = (label: string) => (
    <h3 className="mb-2 font-display text-base font-semibold text-primary">{label}</h3>
  );

  const fieldsBlock = (
    <div className="space-y-4">
      {/* A refusal of one field in the window is said there, once. */}
      {state.kind === 'error' && !ordered.some((f) => f.apiName === state.field) ? (
        <div
          role="alert"
          className="bg-status-danger-soft border border-status-danger/30 text-status-danger px-4 py-2.5 rounded-md text-sm"
        >
          {state.error}
          {state.lost ? (
            <>
              {' '}
              <a href={`/sellium/${slug}`} target="_blank" rel="noreferrer" className="font-semibold underline">
                Ver la lista
              </a>
            </>
          ) : null}
          {state.issues && state.issues.length > 0 ? (
            <ul className="mt-2 list-disc list-inside text-sm">
              {state.issues.map((issue, index) => (
                <li key={`${issue.path}-${index}`}>
                  {issue.path ? (
                    <>
                      <span className="font-medium">
                        {displayFieldLabel(
                          fields.find((f) => f.apiName === issue.path || f.label === issue.path) ?? {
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

      {blocked && state.kind !== 'error' ? (
        <p role="note" className="rounded-md border border-status-danger/30 bg-status-danger-soft px-4 py-2.5 text-sm text-status-danger">
          {NEEDS_ADMIN}
        </p>
      ) : null}

      {mode === 'view' ? (
        <div className="space-y-4">{ordered.map((field) => renderField(field, 12))}</div>
      ) : layout ? (
        <>
          {grid(layout.top, () => 12)}
          {hasLines ? (
            <div data-form-field={LINES}>
              <EntityExtension
                objectKey={objectKey as EntityExtensionObjectKey}
                context="form"
                orderLines={orderLines}
                onOrderLinesChange={(next) => {
                  setOrderLines(next);
                  setFieldErrors((current) =>
                    Object.fromEntries(Object.entries(current).filter(([key]) => key !== LINES)),
                  );
                }}
                orderLineError={orderLineError ?? (fieldErrors[LINES] ? { key: '', message: fieldErrors[LINES] } : undefined)}
                lookupOptions={lookupOptions}
                disabled={isPending}
              />
            </div>
          ) : null}
          {layout.more.length > 0 ? (
            <details
              className="group border-t border-border-subtle"
              open={moreOpen}
              onToggle={(event) => setMoreOpen(event.currentTarget.open)}
            >
              <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg text-base font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-4 shrink-0 group-open:rotate-90" aria-hidden="true" />
                Más datos
                <span className="min-w-0 text-sm font-normal text-text-muted group-open:hidden sm:truncate">
                  {layout.summary}
                </span>
              </summary>
              <div className="space-y-4 pb-1">
                {layout.more.map((group) => (
                  <div key={group['key']}>
                    {group.label ? heading(group.label) : null}
                    {grid(group.fields, (field) => field.formSpan ?? 12)}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </>
      ) : (
        <>
          {sections.map((group) => (
            <div key={group['key']}>
              {group.label ? heading(group.label) : null}
              {grid(group.fields, spanOf)}
            </div>
          ))}
          {pageExtension && recordId && record?.pictures ? (
            <EntityExtension
              objectKey={pageExtension}
              context="form"
              recordId={recordId}
              recordData={record.data}
              pictures={record.pictures}
            />
          ) : null}
        </>
      )}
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
      noValidate
      onSubmit={submit}
      onKeyDown={onKeyDown}
      onFocus={({ currentTarget, target }) => {
        // A window over this one is a child in React and not on screen.
        if (currentTarget.contains(target) && target.matches('input, select, textarea')) lastFocused.current = target;
      }}
      aria-busy={isPending}
      className="record-form text-left"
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