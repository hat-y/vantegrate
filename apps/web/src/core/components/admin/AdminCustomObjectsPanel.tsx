'use client';

// ---------------------------------------------------------------------------
// AdminCustomObjectsPanel.tsx — admin client panel for custom-objects lifecycle.
//
// Renders:
//   - A select-picker that lists ALL custom objects (active + inactive).
//   - For the selected object, the field list with Disable / Restore buttons
//     per field, plus a Create-field form whose `kind` <select> includes
//     `image` and `link` alongside the existing kinds.
//
// The image/link kinds are SELECTABLE — they are NOT auto-added to any object.
// The user picks a kind from the dropdown when they create a field.
//
// UX surface (slide 7):
//   - Disabling an object now uses the in-app ConfirmDialog (not
//     window.confirm) and emits success/error toasts.
//   - Field creation errors that were silently swallowed are now surfaced as
//     both an inline alert and an error toast; user input is preserved so
//     the admin can correct and retry without re-typing.
//   - Every action button is wired with aria-busy + visible pending state so
//     screen readers and sighted users get the same feedback.
//
// `useState` + `useRouter.refresh()` is the standard Next.js RSC pattern: the
// server action fires, the cache invalidates, refresh() re-fetches. We avoid
// react-query / SWR to keep the admin surface free of global state.
//
// The component is marked 'use client' because it owns interactive state
// (selected object, pending field creation, error rendering). Pure data
// fetching lives in the parent server component or server actions (actions.ts).
// ---------------------------------------------------------------------------

import { SafeError, userMessage } from '@/core/lib/errors/userError';
import { useCallback, useMemo, useState, useTransition } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import type { FieldDefinition, ObjectDefinition, FieldKind } from '@/core/types/customObjects';
import {
  createFieldAction,
  listAdminFieldsAction,
  disableFieldAction,
  restoreFieldAction,
  disableObjectAction,
  restoreObjectAction,
  type ActionResult,
} from './actions';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';

const FIELD_KIND_OPTIONS: Array<{ value: FieldKind; label: string }> = [
  { value: 'text', label: 'Texto' },
  { value: 'number', label: 'Número' },
  { value: 'date', label: 'Fecha' },
  { value: 'boolean', label: 'Booleano' },
  { value: 'picklist', label: 'Lista desplegable' },
  { value: 'lookup', label: 'Búsqueda' },
  { value: 'array', label: 'Arreglo' },
  { value: 'image', label: 'Imagen (URL http/https)' },
  { value: 'link', label: 'Enlace (URL http/https)' },
];

interface AdminCustomObjectsPanelProps {
  objects: ObjectDefinition[];
}

/** A server action whose request never arrived answers like any other refusal. */
function unreachable(): { ok: false; error: string } {
  return { ok: false, error: 'No se pudo completar la acción. Intentá de nuevo.' };
}

export default function AdminCustomObjectsPanel({ objects }: AdminCustomObjectsPanelProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [selectedApiName, setSelectedApiName] = useState<string>(
    objects[0]?.apiName ?? '',
  );
  const [, startTransition] = useTransition();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refresh = useCallback(() => {
    startTransition(() => {
      router.refresh();
    });
  }, [router]);

  const selectedObject = useMemo(
    () => objects.find((o) => o.apiName === selectedApiName) ?? null,
    [objects, selectedApiName],
  );

  /**
   * Centralized action-result handler. Kept backward-compatible with the
   * existing signature `(result, successFallback?)` so the per-field
   * helpers below continue to work unchanged.
   *
   * - `result.ok === true`: clear the inline error and surface a success
   *   toast using the fallback message as the description.
   * - `result.ok === false`: keep the inline error AND emit an error toast.
   */
  function handleActionResult(result: ActionResult, successFallback = 'Listo.') {
    if (result.ok) {
      setErrorMessage(null);
      toast({
        type: 'success',
        title: successFallback,
      });
      refresh();
    } else {
      const message = result.error || successFallback;
      setErrorMessage(message);
      toast({
        type: 'error',
        title: 'No se pudo completar la acción',
        description: message,
      });
    }
  }

  return (
    <div className="space-y-6">
      <ObjectPicker
        objects={objects}
        selectedApiName={selectedApiName}
        onChange={setSelectedApiName}
      />

      {errorMessage ? (
        <div
          role="alert"
          className="p-3 rounded border border-red-200 bg-red-50 text-red-800 text-sm"
        >
          {errorMessage}
        </div>
      ) : null}

      {selectedObject ? (
        <ObjectActions
          apiName={selectedObject.apiName}
          isActive={selectedObject.isActive}
          onActionResult={handleActionResult}
        />
      ) : null}

      {selectedObject ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Campos de «{selectedObject.label}»</h2>
          <FieldsTable
            objectApiName={selectedObject.apiName}
            onActionResult={handleActionResult}
          />
          <CreateFieldForm
            objectApiName={selectedObject.apiName}
            objects={objects}
            onCreated={() => {
              void queryClient.invalidateQueries({
                queryKey: ['admin-custom-object-fields', selectedObject.apiName],
              });
              handleActionResult({ ok: true, value: undefined }, 'Campo creado.');
            }}
          />
        </section>
      ) : (
        <p className="text-sm text-gray-500">Selecciona un objeto para administrarlo.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function ObjectPicker({
  objects,
  selectedApiName,
  onChange,
}: {
  objects: ObjectDefinition[];
  selectedApiName: string;
  onChange: (apiName: string) => void;
}) {
  if (objects.length === 0) {
    return (
      <p className="text-sm text-gray-500">No hay objetos personalizados definidos aún.</p>
    );
  }
  return (
    <label className="block">
      <span className="text-sm font-medium text-text-main">Objeto</span>
      <select
        className="mt-1 w-full bg-background border border-border-subtle rounded px-3 py-2 text-sm text-text-main focus:outline-none focus:border-primary"
        value={selectedApiName}
        onChange={(e) => onChange(e.target.value)}
      >
        {objects.map((obj) => (
          <option key={obj.apiName} value={obj.apiName}>
            {obj.label} ({obj.apiName}){obj.isActive ? '' : ' — inactivo'}
          </option>
        ))}
      </select>
    </label>
  );
}

function ObjectActions({
  apiName,
  isActive,
  onActionResult,
}: {
  apiName: string;
  isActive: boolean;
  onActionResult: (result: ActionResult, fallback?: string) => void;
}) {
  const { showConfirm } = useConfirm();
  const [isPending, setIsPending] = useState(false);

  async function handleDisable() {
    const ok = await showConfirm({
      title: 'Desactivar objeto',
      message: `¿Desactivar el objeto «${apiName}»? Sus registros visibles dejan de serlo.`,
      confirmLabel: 'Desactivar',
      cancelLabel: 'Cancelar',
      destructive: true,
    });
    if (!ok) return;

    setIsPending(true);
    try {
      const result = await disableObjectAction({ apiName }).catch(unreachable);
      onActionResult(result, 'Objeto desactivado.');
    } finally {
      setIsPending(false);
    }
  }

  async function handleRestore() {
    setIsPending(true);
    try {
      const result = await restoreObjectAction({ apiName }).catch(unreachable);
      onActionResult(result, 'Objeto restaurado.');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="flex items-center gap-3">
      <span
        className={`inline-block rounded px-2 py-0.5 text-xs ${
          isActive
            ? 'bg-emerald-100 text-emerald-800'
            : 'bg-surface-alt text-text-main border border-border-subtle'
        }`}
      >
        {isActive ? 'Activo' : 'Inactivo'}
      </span>
      {isActive ? (
        <button
          type="button"
          onClick={handleDisable}
          disabled={isPending}
          aria-busy={isPending}
          className="px-3 py-1 text-sm border border-amber-300 text-amber-800 rounded hover:bg-amber-50 disabled:opacity-50"
        >
          {isPending ? 'Desactivando…' : 'Desactivar objeto'}
        </button>
      ) : (
        <button
          type="button"
          onClick={handleRestore}
          disabled={isPending}
          aria-busy={isPending}
          className="px-3 py-1 text-sm border border-emerald-300 text-emerald-800 rounded hover:bg-emerald-50 disabled:opacity-50"
        >
          {isPending ? 'Restaurando…' : 'Restaurar objeto'}
        </button>
      )}
    </div>
  );
}

function FieldsTable({
  objectApiName,
  onActionResult,
}: {
  objectApiName: string;
  onActionResult: (result: ActionResult, fallback?: string) => void;
}) {
  const queryClient = useQueryClient();
  const [pendingFieldId, setPendingFieldId] = useState<string | null>(null);
  const fieldsKey = ['admin-custom-object-fields', objectApiName] as const;

  // The action keeps the server-only admin client and request-cookie access
  // out of this Client Component's module graph. The key carries the object,
  // so switching objects shows that object's own list (no manual reset).
  const fieldsQuery = useQuery({
    queryKey: fieldsKey,
    queryFn: async () => {
      const result = await listAdminFieldsAction({ apiName: objectApiName });
      if (!result.ok) throw new SafeError(result.error || 'No se pudieron cargar los campos.');
      return result.value;
    },
  });
  const fields: FieldDefinition[] | null = fieldsQuery.data ?? null;
  const error: string | null = fieldsQuery.isError
    ? userMessage(fieldsQuery.error, 'Intentá de nuevo.')
    : null;

  function setFieldActive(fieldId: string, isActive: boolean) {
    queryClient.setQueryData<FieldDefinition[]>(fieldsKey, (prev) =>
      prev?.map((f) => (f.id === fieldId ? { ...f, isActive } : f)),
    );
  }

  async function handleDisable(fieldId: string) {
    setPendingFieldId(fieldId);
    try {
      const result = await disableFieldAction({ apiName: objectApiName, fieldId }).catch(unreachable);
      onActionResult(result, 'Campo desactivado.');
      if (result.ok) setFieldActive(fieldId, false);
    } finally {
      setPendingFieldId(null);
    }
  }

  async function handleRestore(fieldId: string) {
    setPendingFieldId(fieldId);
    try {
      const result = await restoreFieldAction({ apiName: objectApiName, fieldId }).catch(unreachable);
      onActionResult(result, 'Campo restaurado.');
      if (result.ok) setFieldActive(fieldId, true);
    } finally {
      setPendingFieldId(null);
    }
  }

  if (error) {
    return (
      <div role="alert" className="text-sm text-red-700">
        <p>No se pudieron cargar los campos: {error}</p>
        <button type="button" className="mt-2 underline" onClick={() => void fieldsQuery.refetch()}>
          Reintentar
        </button>
      </div>
    );
  }
  if (!fields) {
    return <p className="text-sm text-gray-500">Cargando campos…</p>;
  }
  if (fields.length === 0) {
    return <p className="text-sm text-gray-500">Este objeto aún no tiene campos personalizados.</p>;
  }

  return (
    <div className="border border-border-subtle rounded overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-surface-alt text-left">
          <tr>
            <th className="px-3 py-2 font-medium">Etiqueta</th>
            <th className="px-3 py-2 font-medium">apiName</th>
            <th className="px-3 py-2 font-medium">Tipo</th>
            <th className="px-3 py-2 font-medium">Estado</th>
            <th className="px-3 py-2 font-medium text-right">Acciones</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field.id} className="border-t border-border-subtle">
              <td className="px-3 py-2">{field.label}</td>
              <td className="px-3 py-2 font-mono text-xs">{field.apiName}</td>
              <td className="px-3 py-2">{field.kind}</td>
              <td className="px-3 py-2">
                <span
                  className={`inline-block rounded px-2 py-0.5 text-xs ${
                    field.isActive
            ? 'bg-emerald-100 text-emerald-800'
            : 'bg-surface-alt text-text-main border border-border-subtle'
                  }`}
                >
                  {field.isActive ? 'Activo' : 'Inactivo'}
                </span>
              </td>
              <td className="px-3 py-2 text-right">
                {field.isActive ? (
                  <button
                    type="button"
                    onClick={() => handleDisable(field.id)}
                    disabled={pendingFieldId === field.id}
                    aria-busy={pendingFieldId === field.id}
                    className="text-xs px-2 py-1 border border-amber-300 text-amber-800 rounded hover:bg-amber-50 disabled:opacity-50"
                  >
                    {pendingFieldId === field.id ? 'Desactivando…' : 'Desactivar'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleRestore(field.id)}
                    disabled={pendingFieldId === field.id}
                    aria-busy={pendingFieldId === field.id}
                    className="text-xs px-2 py-1 border border-emerald-300 text-emerald-800 rounded hover:bg-emerald-50 disabled:opacity-50"
                  >
                    {pendingFieldId === field.id ? 'Restaurando…' : 'Restaurar'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CreateFieldForm({
  objectApiName,
  objects,
  onCreated,
}: {
  objectApiName: string;
  objects: ObjectDefinition[];
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [apiName, setApiName] = useState('');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [lookupTarget, setLookupTarget] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const lookupTargets = useMemo(
    () => objects.filter((o) => o.isActive !== false && o.apiName !== objectApiName),
    [objects, objectApiName],
  );

  function reset() {
    setApiName('');
    setLabel('');
    setKind('text');
    setLookupTarget('');
    setCreateError(null);
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!apiName.trim() || !label.trim()) return;
    if (kind === 'lookup' && !lookupTarget.trim()) return;
    setIsPending(true);
    setCreateError(null);
    try {
      const result = await createFieldAction({
        apiName: objectApiName,
        field: {
          apiName: apiName.trim(),
          label: label.trim(),
          kind,
          ...(kind === 'lookup'
            ? { config: { objectApiName: lookupTarget.trim() } }
            : {}),
        },
      }).catch(unreachable);
      if (result.ok) {
        reset();
        onCreated();
      } else {
        const message = result.error || 'No se pudo crear el campo.';
        // Preserve the user's input — they only need to fix the offending
        // apiName/label. The form clears only on a successful create.
        setCreateError(message);
        toast({
          type: 'error',
          title: 'No se pudo crear el campo',
          description: message,
        });
      }
    } finally {
      setIsPending(false);
    }
  }

  const canSubmit =
    Boolean(apiName.trim() && label.trim()) &&
    (kind !== 'lookup' || Boolean(lookupTarget.trim()));

  return (
    <form
      onSubmit={handleSubmit}
      aria-busy={isPending}
      className="space-y-3 p-4 border border-border-subtle rounded bg-surface-alt"
    >
      <h3 className="text-sm font-semibold">Agregar campo</h3>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <label className="block">
          <span className="text-xs font-medium text-text-main">apiName</span>
          <input
            type="text"
            value={apiName}
            onChange={(e) => setApiName(e.target.value)}
            placeholder="ej. websiteUrl"
            className="mt-1 w-full bg-background border border-border-subtle rounded px-2 py-1.5 text-sm"
            required
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-text-main">Etiqueta</span>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="ej. Sitio web"
            className="mt-1 w-full bg-background border border-border-subtle rounded px-2 py-1.5 text-sm"
            required
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-text-main">Tipo</span>
          <select
            value={kind}
            onChange={(e) => {
              const next = e.target.value as FieldKind;
              setKind(next);
              if (next !== 'lookup') setLookupTarget('');
            }}
            className="mt-1 w-full bg-background border border-border-subtle rounded px-2 py-1.5 text-sm"
          >
            {FIELD_KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {kind === 'lookup' ? (
        <label className="block max-w-md">
          <span className="text-xs font-medium text-text-main">Relacionado con</span>
          <select
            value={lookupTarget}
            onChange={(e) => setLookupTarget(e.target.value)}
            required
            className="mt-1 w-full bg-background border border-border-subtle rounded px-2 py-1.5 text-sm"
          >
            <option value="">Seleccionar objeto…</option>
            {lookupTargets.map((obj) => (
              <option key={obj.apiName} value={obj.apiName}>
                {obj.label} ({obj.apiName})
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[11px] text-text-muted">
            Como en Salesforce: el lookup vive en este objeto (hijo). En el padre
            aparece automáticamente en Relacionados.
          </span>
        </label>
      ) : null}
      {createError ? (
        <div
          role="alert"
          className="p-2 rounded border border-red-200 bg-red-50 text-red-800 text-xs"
        >
          {createError}
        </div>
      ) : null}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isPending || !canSubmit}
          aria-busy={isPending}
          className="px-3 py-1.5 text-sm font-medium text-white bg-primary rounded hover:bg-primary-strong disabled:opacity-50"
        >
          {isPending ? 'Creando…' : 'Crear campo'}
        </button>
      </div>
    </form>
  );
}