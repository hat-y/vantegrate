'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus } from 'lucide-react';
import type {
  AdminAppDto,
  AdminTabDto,
  CreateAppRequest,
  CreateTabRequest,
  ReorderRequest,
  UpdateAppRequest,
  UpdateTabRequest,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import {
  CellText,
  SetupPageHeader,
  setupBtn,
  setupBtnPrimary,
  setupIconBtn,
  setupInput,
  setupLabel,
} from '../ui';
import { NAVIGATION_QUERY_KEY, fetchNavigation, seg, write, type Write } from './client';

/**
 * «?vista=completa» of Apps de la empresa, linked from nowhere: what the customer's page leaves out
 * (creating apps and tabs, hiding them). Apps and tabs are never deleted (system apps included): they
 * are hidden (`isActive: false`) and shown again. Order is changed with the full-list PUT (every slug,
 * hidden ones included). Slugs are immutable once created.
 */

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
    <span className="rounded-full bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">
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
        className={`${setupInput} min-w-[12rem]`}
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
        className={setupBtnPrimary}
        disabled={props.busy}
        aria-label={`Guardar nombre de ${props.current}`}
        onClick={() => void submit()}
      >
        Guardar
      </button>
      <button type="button" className={setupBtn} onClick={props.onClose}>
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
        className={setupIconBtn}
        aria-label={`Subir ${props.what} ${props.label}`}
        disabled={props.busy || props.index === 0}
        onClick={() => props.onMove(-1)}
      >
        <ArrowUp className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        className={setupIconBtn}
        aria-label={`Bajar ${props.what} ${props.label}`}
        disabled={props.busy || props.index === props.count - 1}
        onClick={() => props.onMove(1)}
      >
        <ArrowDown className="size-4" aria-hidden />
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
            <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-main">
              <CellText text={tab.label} />
              {tab.isActive ? null : <Badge>Oculta</Badge>}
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
          className={setupIconBtn}
          aria-label={`Renombrar pestaña ${tab.label}`}
          disabled={busy}
          onClick={() => setRenaming(true)}
        >
          <Pencil className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          className={setupIconBtn}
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
            <EyeOff className="size-4" aria-hidden />
          ) : (
            <Eye className="size-4" aria-hidden />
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
        className={setupBtn}
        aria-label={`Agregar pestaña a ${app.label}`}
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" aria-hidden /> Agregar pestaña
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
      className="grid items-end gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className={setupLabel}>
        Nombre de la pestaña
        <input className={setupInput} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label className={setupLabel}>
        Identificador de la pestaña
        <input
          className={`${setupInput} font-mono`}
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
        />
      </label>
      <label className={setupLabel}>
        Clave del componente
        <input
          className={`${setupInput} font-mono`}
          value={componentKey}
          onChange={(event) => setComponentKey(event.target.value)}
        />
      </label>
      <label className={setupLabel}>
        Objeto (API name)
        <input
          className={`${setupInput} font-mono`}
          value={objectApiName}
          onChange={(event) => setObjectApiName(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className={setupBtnPrimary} disabled={busy || !label.trim() || !slug.trim()}>
          Crear pestaña
        </button>
        <button type="button" className={setupBtn} onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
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
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-5 py-3">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          {renaming ? (
            <RenameForm
              current={app.label}
              busy={busy}
              onSave={(label) => patch({ label }, `Renombraste la app «${app.label}» a «${label}».`)}
              onClose={() => setRenaming(false)}
            />
          ) : (
            <>
              <h2 className="flex min-w-0 items-center gap-2 font-display text-base font-semibold text-primary">
                <CellText text={app.label} />
                {app.isSystem ? <Badge>Sistema</Badge> : null}
                {app.isActive ? null : <Badge>Oculta</Badge>}
                {app.licensed ? null : <Badge>Sin licencia</Badge>}
              </h2>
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
            className={setupIconBtn}
            aria-label={`Renombrar app ${app.label}`}
            disabled={busy}
            onClick={() => setRenaming(true)}
          >
            <Pencil className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className={setupIconBtn}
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
              <EyeOff className="size-4" aria-hidden />
            ) : (
              <Eye className="size-4" aria-hidden />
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
        <p className="px-5 py-3 text-sm text-text-muted">Esta app todavía no tiene pestañas.</p>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {app.tabs.map((tab, i) => (
            <TabRow key={tab.slug} app={app} tab={tab} index={i} busy={busy} run={run} errors={errors} />
          ))}
        </ul>
      )}
      <div className="border-t border-border-subtle px-5 py-3">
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
      className="grid items-end gap-3 rounded-xl border border-border-subtle bg-surface p-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className={setupLabel}>
        Nombre de la app
        <input className={setupInput} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label className={setupLabel}>
        Identificador de la app
        <input
          className={`${setupInput} font-mono`}
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
        />
      </label>
      <button type="submit" className={setupBtnPrimary} disabled={busy || !label.trim() || !slug.trim()}>
        Crear app
      </button>
      <RowError errors={errors} scope="create-app" />
    </form>
  );
}

export function FullNavigationPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [errors, setErrors] = useState<Errors>({});

  const query = useQuery({ queryKey: NAVIGATION_QUERY_KEY, queryFn: fetchNavigation, retry: false });

  const mutation = useMutation({
    mutationFn: write,
    onSettled: () => queryClient.invalidateQueries({ queryKey: NAVIGATION_QUERY_KEY }),
  });

  const run: Run = async (op, { scope, done }) => {
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== scope)));
    try {
      await mutation.mutateAsync(op);
      toast({ title: done, type: 'success' });
      return true;
    } catch (err) {
      const text = userMessage(err, 'No se pudo completar la operación.');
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
          { label: 'Empresa' },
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
          <p>{userMessage(query.error, 'No se pudo cargar la navegación.')}</p>
          <button type="button" className={`${setupBtnPrimary} mt-3`} onClick={() => void query.refetch()}>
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
