'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus } from 'lucide-react';
import type {
  AdminAppDto,
  AdminNavigationDto,
  AdminTabDto,
  CreateAppRequest,
  CreateTabRequest,
  ReorderRequest,
  UpdateAppRequest,
  UpdateTabRequest,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { SetupPageHeader } from './ui';

/**
 * Setup → Apps y menú → Apps y pestañas del menú (S30, T53).
 *
 * Administers the tenant navigation on Rust `/api/v1/admin/navigation` through
 * the `/api/setup/navigation/**` BFF. Apps and tabs are never deleted (system
 * apps included): they are hidden (`isActive: false`) and shown again. Order
 * is changed with the full-list PUT (every slug, hidden ones included).
 * Slugs are immutable once created.
 */

const NAV_URL = '/api/setup/navigation';
const QUERY_KEY = ['setup', 'navigation'] as const;

const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';
const btnGhost =
  'inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface px-2 py-1 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-text-muted disabled:opacity-50 transition-colors';
const inputCls =
  'rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main';
const labelCls = 'flex flex-col gap-1 text-xs font-semibold text-text-muted';

// ---- Errors (Spanish; the backend detail is English) -------------------------------------------

const CODE_MESSAGES: Record<string, string> = {
  DUPLICATE_APP: 'Ya existe una app con ese identificador.',
  DUPLICATE_TAB: 'Ya existe una pestaña con ese identificador en esta app.',
  APP_NOT_FOUND: 'La app ya no existe. Se recargó la lista.',
  TAB_NOT_FOUND: 'La pestaña ya no existe. Se recargó la lista.',
  INVALID_OBJECT: 'El objeto no existe o está desactivado.',
  INVALID_ORDER: 'La lista cambió mientras la editabas. Se recargó; volvé a intentarlo.',
  MODULE_NOT_LICENSED: 'Tu organización no tiene licencia para ese módulo.',
  FORBIDDEN: 'No tenés permiso para administrar la configuración.',
};

const POINTER_MESSAGES: Record<string, string> = {
  '/slug':
    'El identificador debe empezar con una letra minúscula y usar solo minúsculas, números o guiones (máximo 40). "order" está reservado.',
  '/label': 'El nombre es obligatorio (máximo 80 caracteres).',
  '/componentKey':
    'La clave del componente debe tener letras y números, empezando con una letra.',
  '/objectApiName': 'El nombre API del objeto no es válido.',
};

export class NavigationApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'NavigationApiError';
    this.status = status;
    this.code = code;
  }
}

async function toError(res: Response): Promise<NavigationApiError> {
  let body: {
    code?: string;
    error?: string;
    errors?: { pointer?: string }[];
  } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // non-JSON body: generic message below
  }
  const code = typeof body.code === 'string' ? body.code : undefined;
  let message: string | undefined;
  if (code === 'VALIDATION_ERROR') {
    const pointer = body.errors?.find((item) => typeof item.pointer === 'string')?.pointer;
    message = (pointer && POINTER_MESSAGES[pointer]) || 'Los datos enviados no son válidos.';
  } else if (code && CODE_MESSAGES[code]) {
    message = CODE_MESSAGES[code];
  } else if (!code && typeof body.error === 'string') {
    // BFF-owned errors (401/403/503) are already Spanish.
    message = body.error;
  }
  if (!message) {
    message =
      res.status === 403
        ? CODE_MESSAGES.FORBIDDEN
        : `No se pudo completar la operación (error ${res.status}).`;
  }
  return new NavigationApiError(message, res.status, code);
}

// ---- Client ------------------------------------------------------------------------------------

type Write = { method: 'POST' | 'PUT' | 'PATCH'; path: string; body: unknown };

async function fetchNavigation(): Promise<AdminNavigationDto> {
  const res = await fetch(NAV_URL, { cache: 'no-store' });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as AdminNavigationDto;
}

async function write(op: Write): Promise<void> {
  const res = await fetch(`${NAV_URL}${op.path}`, {
    method: op.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(op.body),
  });
  if (!res.ok) throw await toError(res);
}

const seg = encodeURIComponent;

function move<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...list];
  const target = index + delta;
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

// ---- UI ----------------------------------------------------------------------------------------

/**
 * `scope` says where the error is drawn (the row or form that failed); `done` is the success toast.
 */
type RunMeta = { scope: string; done: string };
type Run = (op: Write, meta: RunMeta) => Promise<boolean>;
type Errors = Record<string, string>;

function RowError({ errors, scope }: { errors: Errors; scope: string }) {
  const text = errors[scope];
  return text ? (
    <p role="alert" className="w-full text-xs font-medium text-status-danger">
      {text}
    </p>
  ) : null;
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold text-text-muted">
      {children}
    </span>
  );
}

function RenameForm(props: {
  current: string;
  busy: boolean;
  onSave: (label: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(props.current);
  const submit = async () => {
    const label = value.trim();
    if (!label || label === props.current) return props.onClose();
    if (await props.onSave(label)) props.onClose();
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <input
        className={`${inputCls} min-w-[12rem]`}
        aria-label={`Nuevo nombre de ${props.current}`}
        value={value}
        autoFocus
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void submit();
          }
          if (event.key === 'Escape') props.onClose();
        }}
      />
      <button
        type="button"
        className={btnPrimary}
        disabled={props.busy}
        aria-label={`Guardar nombre de ${props.current}`}
        onClick={() => void submit()}
      >
        Guardar
      </button>
      <button type="button" className={btnGhost} onClick={props.onClose}>
        Cancelar
      </button>
    </span>
  );
}

function Mover(props: {
  what: 'app' | 'pestaña';
  label: string;
  index: number;
  count: number;
  busy: boolean;
  onMove: (delta: -1 | 1) => void;
}) {
  return (
    <>
      <button
        type="button"
        className={btnGhost}
        aria-label={`Subir ${props.what} ${props.label}`}
        disabled={props.busy || props.index === 0}
        onClick={() => props.onMove(-1)}
      >
        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
      </button>
      <button
        type="button"
        className={btnGhost}
        aria-label={`Bajar ${props.what} ${props.label}`}
        disabled={props.busy || props.index === props.count - 1}
        onClick={() => props.onMove(1)}
      >
        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
      </button>
    </>
  );
}

function TabRow(props: {
  app: AdminAppDto;
  tab: AdminTabDto;
  index: number;
  busy: boolean;
  run: Run;
  errors: Errors;
}) {
  const { app, tab, index, busy, run, errors } = props;
  const [renaming, setRenaming] = useState(false);
  const path = `/apps/${seg(app.slug)}/tabs/${seg(tab.slug)}`;
  const scope = `tab:${app.slug}/${tab.slug}`;
  const patch = (body: UpdateTabRequest, done: string) =>
    run({ method: 'PATCH', path, body }, { scope, done });
  const kind = tab.objectApiName
    ? `Objeto ${tab.objectApiName}`
    : `Componente ${tab.componentKey ?? ''}`;
  return (
    <li
      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2 ${tab.isActive ? '' : 'opacity-60'}`}
    >
      <div className="min-w-0 flex-1">
        {renaming ? (
          <RenameForm
            current={tab.label}
            busy={busy}
            onSave={(label) => patch({ label }, `Renombraste la pestaña «${tab.label}» a «${label}».`)}
            onClose={() => setRenaming(false)}
          />
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm font-semibold text-text-main">
              {tab.label}
              {tab.isActive ? null : <Badge>Oculta</Badge>}
            </p>
            <p className="font-mono text-[11px] text-text-muted">
              <span>{tab.slug}</span> · {kind}
            </p>
          </>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Mover
          what="pestaña"
          label={tab.label}
          index={index}
          count={app.tabs.length}
          busy={busy}
          onMove={(delta) => {
            const body: ReorderRequest = {
              slugs: move(
                app.tabs.map((t) => t.slug),
                index,
                delta,
              ),
            };
            void run(
              { method: 'PUT', path: `/apps/${seg(app.slug)}/tabs/order`, body },
              { scope, done: `Moviste la pestaña «${tab.label}».` },
            );
          }}
        />
        <button
          type="button"
          className={btnGhost}
          aria-label={`Renombrar pestaña ${tab.label}`}
          disabled={busy}
          onClick={() => setRenaming(true)}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden />
        </button>
        <button
          type="button"
          className={btnGhost}
          aria-label={`${tab.isActive ? 'Ocultar' : 'Mostrar'} pestaña ${tab.label}`}
          disabled={busy}
          onClick={() =>
            void patch(
              { isActive: !tab.isActive },
              `${tab.isActive ? 'Ocultaste' : 'Mostraste'} la pestaña «${tab.label}».`,
            )
          }
        >
          {tab.isActive ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden />
          )}
        </button>
      </div>
      <RowError errors={errors} scope={scope} />
    </li>
  );
}

function AddTabForm({
  app,
  busy,
  run,
  errors,
}: {
  app: AdminAppDto;
  busy: boolean;
  run: Run;
  errors: Errors;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [slug, setSlug] = useState('');
  const [componentKey, setComponentKey] = useState('');
  const [objectApiName, setObjectApiName] = useState('');
  if (!open) {
    return (
      <button
        type="button"
        className={btnGhost}
        aria-label={`Agregar pestaña a ${app.label}`}
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden /> Agregar pestaña
      </button>
    );
  }
  const submit = async () => {
    const body: CreateTabRequest = { slug: slug.trim(), label: label.trim() };
    if (componentKey.trim()) body.componentKey = componentKey.trim();
    if (objectApiName.trim()) body.objectApiName = objectApiName.trim();
    if (
      await run(
        { method: 'POST', path: `/apps/${seg(app.slug)}/tabs`, body },
        { scope: `add-tab:${app.slug}`, done: `Creaste la pestaña «${body.label}» en «${app.label}».` },
      )
    ) {
      setOpen(false);
      setLabel('');
      setSlug('');
      setComponentKey('');
      setObjectApiName('');
    }
  };
  return (
    <form
      aria-label={`Crear pestaña en ${app.label}`}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className={labelCls}>
        Nombre de la pestaña
        <input className={inputCls} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label className={labelCls}>
        Identificador de la pestaña
        <input
          className={`${inputCls} font-mono`}
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
        />
      </label>
      <label className={labelCls}>
        Clave del componente
        <input
          className={`${inputCls} font-mono`}
          value={componentKey}
          onChange={(event) => setComponentKey(event.target.value)}
        />
      </label>
      <label className={labelCls}>
        Objeto (API name)
        <input
          className={`${inputCls} font-mono`}
          value={objectApiName}
          onChange={(event) => setObjectApiName(event.target.value)}
        />
      </label>
      <button type="submit" className={btnPrimary} disabled={busy || !label.trim() || !slug.trim()}>
        Crear pestaña
      </button>
      <button type="button" className={btnGhost} onClick={() => setOpen(false)}>
        Cancelar
      </button>
      <RowError errors={errors} scope={`add-tab:${app.slug}`} />
    </form>
  );
}

function AppCard(props: {
  app: AdminAppDto;
  index: number;
  apps: readonly AdminAppDto[];
  busy: boolean;
  run: Run;
  errors: Errors;
}) {
  const { app, index, apps, busy, run, errors } = props;
  const [renaming, setRenaming] = useState(false);
  const scope = `app:${app.slug}`;
  const patch = (body: UpdateAppRequest, done: string) =>
    run({ method: 'PATCH', path: `/apps/${seg(app.slug)}`, body }, { scope, done });
  return (
    <section
      aria-label={`App ${app.label}`}
      className={`rounded-xl border border-border-subtle bg-surface ${app.isActive ? '' : 'opacity-80'}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameForm
              current={app.label}
              busy={busy}
              onSave={(label) => patch({ label }, `Renombraste la app «${app.label}» a «${label}».`)}
              onClose={() => setRenaming(false)}
            />
          ) : (
            <>
              <h2 className="flex items-center gap-2 font-display text-base font-semibold text-text-main">
                {app.label}
                {app.isSystem ? <Badge>Sistema</Badge> : null}
                {app.isActive ? null : <Badge>Oculta</Badge>}
                {app.licensed ? null : <Badge>Sin licencia</Badge>}
              </h2>
              <p className="font-mono text-[11px] text-text-muted">{app.slug}</p>
            </>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Mover
            what="app"
            label={app.label}
            index={index}
            count={apps.length}
            busy={busy}
            onMove={(delta) => {
              const body: ReorderRequest = {
                slugs: move(
                  apps.map((a) => a.slug),
                  index,
                  delta,
                ),
              };
              void run(
                { method: 'PUT', path: '/apps/order', body },
                { scope, done: `Moviste la app «${app.label}».` },
              );
            }}
          />
          <button
            type="button"
            className={btnGhost}
            aria-label={`Renombrar app ${app.label}`}
            disabled={busy}
            onClick={() => setRenaming(true)}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            className={btnGhost}
            aria-label={`${app.isActive ? 'Ocultar' : 'Mostrar'} app ${app.label}`}
            disabled={busy}
            onClick={() =>
              void patch(
                { isActive: !app.isActive },
                `${app.isActive ? 'Ocultaste' : 'Mostraste'} la app «${app.label}».`,
              )
            }
          >
            {app.isActive ? (
              <EyeOff className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Eye className="h-3.5 w-3.5" aria-hidden />
            )}
          </button>
        </div>
      </header>
      {errors[scope] ? (
        <div className="border-b border-border-subtle px-4 py-2">
          <RowError errors={errors} scope={scope} />
        </div>
      ) : null}
      {app.tabs.length === 0 ? (
        <p className="px-4 py-3 text-sm text-text-muted">Esta app todavía no tiene pestañas.</p>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {app.tabs.map((tab, i) => (
            <TabRow key={tab.slug} app={app} tab={tab} index={i} busy={busy} run={run} errors={errors} />
          ))}
        </ul>
      )}
      <div className="border-t border-border-subtle px-4 py-3">
        <AddTabForm app={app} busy={busy} run={run} errors={errors} />
      </div>
    </section>
  );
}

function CreateAppForm({ busy, run, errors }: { busy: boolean; run: Run; errors: Errors }) {
  const [label, setLabel] = useState('');
  const [slug, setSlug] = useState('');
  const submit = async () => {
    const body: CreateAppRequest = { slug: slug.trim(), label: label.trim() };
    if (
      await run(
        { method: 'POST', path: '/apps', body },
        { scope: 'create-app', done: `Creaste la app «${body.label}».` },
      )
    ) {
      setLabel('');
      setSlug('');
    }
  };
  return (
    <form
      aria-label="Crear app"
      className="flex flex-wrap items-end gap-3 rounded-xl border border-border-subtle bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className={labelCls}>
        Nombre de la app
        <input className={inputCls} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label className={labelCls}>
        Identificador de la app
        <input
          className={`${inputCls} font-mono`}
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
        />
      </label>
      <button type="submit" className={btnPrimary} disabled={busy || !label.trim() || !slug.trim()}>
        Crear app
      </button>
      <RowError errors={errors} scope="create-app" />
    </form>
  );
}

export function NavigationAdminPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [errors, setErrors] = useState<Errors>({});

  const query = useQuery({ queryKey: QUERY_KEY, queryFn: fetchNavigation, retry: false });

  const mutation = useMutation({
    mutationFn: write,
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const run: Run = async (op, { scope, done }) => {
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== scope)));
    try {
      await mutation.mutateAsync(op);
      toast({ title: done, type: 'success' });
      return true;
    } catch (err) {
      const text = err instanceof Error ? err.message : 'No se pudo completar la operación.';
      setErrors((prev) => ({ ...prev, [scope]: text }));
      return false;
    }
  };
  const busy = mutation.isPending;
  const apps = query.data?.apps ?? [];

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Apps y menú' },
          { label: 'Apps y pestañas del menú' },
        ]}
        title="Apps y pestañas del menú"
        description="Ordená, renombrá, ocultá y creá las apps y pestañas del menú. Nada se elimina: se ocultan. Estas apps y pestañas son también lo que los conjuntos de permisos pueden otorgar."
      />

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando apps y pestañas…</p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{query.error.message || 'No se pudo cargar la navegación.'}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <>
          <CreateAppForm busy={busy} run={run} errors={errors} />
          <div className="space-y-4">
            {apps.map((app, index) => (
              <AppCard
                key={app.slug}
                app={app}
                index={index}
                apps={apps}
                busy={busy}
                run={run}
                errors={errors}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
