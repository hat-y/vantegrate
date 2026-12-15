'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { updatePermissionSet } from '@/core/setup/permissions/client';
import type { PermissionSetDto, SetupApiError } from '@/core/setup/permissions/types';
import { ACTIONS_KEY, vantiosAdmin } from './adminClient';

/** Display order and name of the apps of the write actions (the key prefix of each action). */
const ACTION_APPS: Record<string, string> = {
  arconte: 'Arconte',
  console: 'Consola',
  records: 'Registros',
  orders: 'Pedidos de Sellium',
};

/**
 * Grants of VantiOS that are not write actions (S26): a normal grant like any other, included in
 * the administrator sets and assignable here. `tool.vantios-models:execute` opens Setup › VantiOS ›
 * Modelos; `tool.vantios-conversations:execute` opens Setup › VantiOS › Conversaciones (S27).
 */
export const VANTIOS_SETTING_GRANTS: ReadonlyArray<{ grantKey: string; label: string; description: string }> = [
  {
    grantKey: 'tool.vantios-models:execute',
    label: 'VantiOS · Modelos',
    description: 'Ver y cambiar los modelos de VantiOS',
  },
  {
    grantKey: 'tool.vantios-conversations:execute',
    label: 'VantiOS · Conversaciones',
    description: 'Ver, abrir y exportar las conversaciones de otras personas para diagnosticarlas (cada apertura queda auditada)',
  },
];

const btnSecondary =
  'rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors';
const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';

/** The query the editor uses to know whether this organization has the VantiOS actions at all. */
export function useVantiosActions() {
  return useQuery({
    queryKey: ACTIONS_KEY,
    queryFn: vantiosAdmin.getActions,
    retry: false,
  });
}

/**
 * Rewrites the VantiOS grants this pane lists (the actions plus the settings grants) to exactly
 * `on`, keeping every other grant.
 */
export function withActionGrants(
  grants: ReadonlyArray<string>,
  actions: ReadonlyArray<VantiosActionDto>,
  on: ReadonlySet<string>,
): string[] {
  const listed = [...actions.map((a) => a.grantKey), ...VANTIOS_SETTING_GRANTS.map((g) => g.grantKey)];
  const owned = new Set(listed);
  const kept = grants.filter((g) => !owned.has(g));
  return [...new Set([...kept, ...listed.filter((g) => on.has(g))])].sort();
}

export interface VantiosActionGrantsPaneProps {
  set: PermissionSetDto;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onSetUpdated: (set: PermissionSetDto) => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
  onBack: () => void;
}

/**
 * The "VantiOS" group of a permission set (S13): one checkbox per write action of the assistant.
 * Each is its own grant `tool.vantios-<app>-<action>:execute`; VantiOS offers the action only to
 * someone who holds it AND the permission of the screen (shown next to each one).
 */
export function VantiosActionGrantsPane({
  set,
  pending,
  onPending,
  onSetUpdated,
  onError,
  onStatus,
  onBack,
}: VantiosActionGrantsPaneProps) {
  const actions = useVantiosActions();
  const list = actions.data ?? [];
  const held = new Set(set.grants);
  const [edit, setEdit] = useState<Set<string> | null>(null);
  const listed = [...list.map((a) => a.grantKey), ...VANTIOS_SETTING_GRANTS.map((g) => g.grantKey)];
  const on = edit ?? new Set(listed.filter((g) => held.has(g)));
  const editing = edit !== null;

  const toggle = (grant: string, checked: boolean) => {
    const next = new Set(on);
    if (checked) next.add(grant);
    else next.delete(grant);
    setEdit(next);
  };

  const save = () => {
    onError(null);
    onStatus(null);
    // Without the catalogue the checkboxes mean nothing: refuse instead of reporting a save.
    if (!actions.isSuccess || list.length === 0) {
      onError('No se pudo cargar la lista de acciones de VantiOS; no se guardó nada.');
      return;
    }
    onPending(async () => {
      try {
        const grants = withActionGrants(set.grants, list, on);
        const updated = await updatePermissionSet(set.key, { grants });
        onSetUpdated({
          ...set,
          ...updated,
          grants: Array.isArray(updated.grants) ? updated.grants : grants,
        });
        setEdit(null);
        onStatus('Acciones de VantiOS guardadas.');
      } catch (err) {
        onError(
          err && typeof err === 'object' && 'message' in err
            ? String((err as SetupApiError).message)
            : 'No se pudieron guardar las acciones de VantiOS.',
        );
      }
    });
  };

  const groups = Object.entries(ACTION_APPS)
    .map(([app, label]) => ({ app, label, items: list.filter((a) => a.app === app) }))
    .filter((g) => g.items.length > 0);

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            setEdit(null);
            onBack();
          }}
          className={btnSecondary}
        >
          ← Resumen
        </button>
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <>
              <button type="button" onClick={() => setEdit(null)} disabled={pending} className={btnSecondary}>
                Cancelar
              </button>
              <button
                type="button"
                onClick={save}
                disabled={pending || !actions.isSuccess}
                className={btnPrimary}
              >
                {pending ? 'Guardando…' : 'Guardar'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setEdit(new Set(on))}
              disabled={pending || actions.isPending || actions.isError}
              className={btnPrimary}
            >
              Editar
            </button>
          )}
        </div>
      </div>

      <header>
        <h2 className="font-display text-lg font-semibold text-text-main">VantiOS · Acciones</h2>
        <p className="mt-1 text-sm text-text-muted">
          Qué puede hacer con VantiOS cada persona de este conjunto de permisos: configurarlo y qué acciones puede proponerle el asistente. Además de la acción, la
          persona necesita el permiso de la pantalla; VantiOS siempre pide confirmación antes de ejecutarla.
        </p>
      </header>

      {actions.isPending ? (
        <p className="text-sm text-text-muted">Cargando acciones…</p>
      ) : actions.isError ? (
        <p role="alert" className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-4 text-sm text-text-muted">
          Las acciones de VantiOS no están disponibles para esta organización.
        </p>
      ) : (
        <>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-text-main">Configuración</h3>
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card">
            {VANTIOS_SETTING_GRANTS.map((item) => (
              <li key={item.grantKey} className="flex items-start justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-text-main">{item.label}</p>
                  <p className="text-xs text-text-muted">{item.description}</p>
                  <p className="mt-1 font-mono text-[11px] text-text-muted">{item.grantKey}</p>
                </div>
                <input
                  type="checkbox"
                  checked={on.has(item.grantKey)}
                  disabled={pending || !editing}
                  aria-label={item.label}
                  onChange={(e) => toggle(item.grantKey, e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                />
              </li>
            ))}
          </ul>
        </div>
        {groups.map((group) => (
          <div key={group.app} className="space-y-2">
            <h3 className="text-sm font-semibold text-text-main">{group.label}</h3>
            <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card">
              {group.items.map((action) => (
                <li key={action.key} className="flex items-start justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-text-main">{action.label}</p>
                    <p className="text-xs text-text-muted">{action.description}</p>
                    <p className="mt-1 font-mono text-[11px] text-text-muted">{action.grantKey}</p>
                    <p className="text-[11px] text-text-muted">
                      Además necesita: <span className="font-mono">{action.requiredCapability}</span>
                      {action.reversible ? '' : ' · Irreversible'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={on.has(action.grantKey)}
                    disabled={pending || !editing}
                    aria-label={`${action.label} · VantiOS`}
                    onChange={(e) => toggle(action.grantKey, e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
        </>
      )}
    </section>
  );
}
