'use client';

import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { ActionSwitchRow } from '@/core/setup/components/permission-set-detail/ActionSwitchRow';
import { PanelSection } from '@/core/setup/components/permission-set-detail/presentation/PanelSection';
import { ACTIONS_KEY, AdminApiError, vantiosAdmin } from './adminClient';

/** Display order and name of the apps of the write actions (the key prefix of each action). */
const ACTION_APPS: Record<string, string> = {
  arconte: 'Arconte',
  console: 'Consola',
  records: 'Registros',
  orders: 'Pedidos de Sellium',
  users: 'Usuarios',
};

/**
 * Grants of VantiOS that are not write actions (S26): a normal grant like any other, included in
 * the administrator sets and assignable here. `tool.vantios-models:execute` opens Setup › VantiOS ›
 * Modelos; `tool.external-credentials:execute` opens Setup › Credenciales externas (S12, tenant-level, not
 * VantiOS-only); `tool.vantios-conversations:execute` opens Setup › VantiOS › Conversaciones (S27);
 * `tool.vantios-attachments:execute` lets a person attach files (the organization setting too, S8);
 * `tool.vantios-voice:execute` lets a person send voice notes (the setting too);
 * `tool.vantios-knowledge:execute` lets VantiOS search the knowledge base (`kb.search`); the four
 * `tool.vantios-<app>-read:execute` let it query each app (S6), on top of the screen permission.
 */
export const VANTIOS_SETTING_GRANTS: ReadonlyArray<{ grantKey: string; label: string; description: string }> = [
  {
    grantKey: 'tool.external-credentials:execute',
    label: 'Credenciales externas',
    description:
      'Ver, cargar, reemplazar y quitar las credenciales externas de la organización (la clave de OpenRouter propia). Nunca se muestran: solo los últimos 4 caracteres',
  },
  {
    grantKey: 'tool.vantios-models:execute',
    label: 'Modelos',
    description: 'Ver y cambiar los modelos de VantiOS',
  },
  {
    grantKey: 'tool.vantios-conversations:execute',
    label: 'Conversaciones',
    description: 'Ver, abrir y exportar las conversaciones de otras personas para diagnosticarlas (cada apertura queda auditada)',
  },
  {
    grantKey: 'tool.vantios-knowledge:execute',
    label: 'Conocimiento',
    description: 'Consultar la base de conocimiento (Vantegrate y de tu organización)',
  },
  {
    grantKey: 'tool.vantios-attachments:execute',
    label: 'Adjuntar archivos',
    description:
      'Adjuntar imágenes, PDF, Word y texto a un mensaje de VantiOS. Funciona solo si la organización permite adjuntos en Ajustes',
  },
  {
    grantKey: 'tool.vantios-voice:execute',
    label: 'Notas de voz',
    description:
      'Mandar notas de voz a VantiOS: se transcriben una sola vez y el audio se descarta. Funciona solo si la organización permite notas de voz en Ajustes',
  },
  {
    grantKey: 'tool.vantios-arconte-read:execute',
    label: 'Consultar Arconte',
    description:
      'Documentos, estadísticas y precios de compra de Arconte',
  },
  {
    grantKey: 'tool.vantios-sellium-read:execute',
    label: 'Consultar Sellium',
    description:
      'El panel y las ventas de Sellium',
  },
  {
    grantKey: 'tool.vantios-console-read:execute',
    label: 'Consultar la consola de chat',
    description:
      'Lee el panel, resume y busca conversaciones. Las acciones de la consola (asignar, cerrar, reabrir, tomar o devolver el control) necesitan este permiso para encontrar la conversación',
  },
  {
    grantKey: 'tool.vantios-records-read:execute',
    label: 'Consultar registros',
    description:
      'Describe objetos y lista o lee registros. Las acciones sobre registros necesitan este permiso para encontrarlos',
  },
  {
    grantKey: 'tool.vantios-users-read:execute',
    label: 'Consultar usuarios',
    description:
      'Lista y consulta los usuarios de la organización. Solo funciona si además tiene «Administrar Configuración»',
  },
  {
    grantKey: 'tool.vantios-visual-stats:execute',
    label: 'Estadísticas visuales',
    description:
      'Generar gráficos interactivos y guardar reportes en VantiOS. Solo puede graficar datos que el permiso de cada pantalla ya permite leer',
  },
];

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

/** What the pane lists for a search: the settings grants and the actions by app. */
export function filterVantiosRows(actions: ReadonlyArray<VantiosActionDto>, query: string) {
  const q = query.trim().toLowerCase();
  const matches = (text: string) => !q || text.toLowerCase().includes(q);
  const settings = VANTIOS_SETTING_GRANTS.filter((g) => matches(`${g.label} ${g.description}`));
  const groups = Object.entries(ACTION_APPS)
    .map(([app, label]) => ({
      app,
      label,
      items: actions.filter((a) => a.app === app && matches(`${a.label} ${a.description} ${label}`)),
    }))
    .filter((g) => g.items.length > 0);
  return { settings, groups };
}

/** The settings grants that let VantiOS read an app; the rest are functions of the assistant. */
const isReadGrant = (grantKey: string) => /-read:execute$/.test(grantKey);

type Section = {
  id: string;
  title: string;
  /** Said once for the whole section. */
  note?: string;
  rows: { id: string; grantKey: string; label: string; hint: string; sensitive: boolean }[];
};

function sectionsOf(actions: ReadonlyArray<VantiosActionDto>, query: string): Section[] {
  const { settings, groups } = filterVantiosRows(actions, query);
  const setting = (g: (typeof settings)[number]) => ({
    id: `vantios-${g.grantKey}`,
    grantKey: g.grantKey,
    label: g.label,
    hint: g.description,
    sensitive: false,
  });
  return [
    { id: 'funciones', title: 'Funciones', rows: settings.filter((g) => !isReadGrant(g.grantKey)).map(setting) },
    {
      id: 'consultas',
      title: 'Qué puede consultar',
      note: 'VantiOS solo lee lo que la persona ya puede ver en cada pantalla.',
      rows: settings.filter((g) => isReadGrant(g.grantKey)).map(setting),
    },
    ...groups.map((group) => ({
      id: group.app,
      title: `Acciones en ${group.label}`,
      rows: group.items.map((action) => ({
        id: `vantios-${action.key}`,
        grantKey: action.grantKey,
        label: action.label,
        hint: action.reversible ? action.description : `${action.description} No se puede deshacer.`,
        sensitive: !action.reversible,
      })),
    })),
  ].filter((section) => section.rows.length > 0);
}

export interface VantiosActionGrantsPaneProps {
  /** The catalogue of write actions (the editor loads it once and shares it with the summary). */
  actions: ReadonlyArray<VantiosActionDto>;
  /** The grants of the draft. */
  grants: ReadonlyArray<string>;
  /** Text typed in the search of «Apps y acciones»; empty shows everything. */
  query?: string;
  onToggle: (grantKey: string, on: boolean) => void;
}

/**
 * «Lo que VantiOS puede hacer por esta persona»: collapsible sections with a counter and one switch per
 * action. Each is its own grant `tool.vantios-<app>-<action>:execute`; VantiOS offers the action only to
 * someone who holds it AND can open the tab of the app. A search opens every section it finds.
 */
export function VantiosActionGrantsPane({ actions, grants, query = '', onToggle }: VantiosActionGrantsPaneProps) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(['funciones']));
  const held = new Set(grants);
  const searching = query.trim() !== '';
  const sections = sectionsOf(actions, query);
  if (sections.length === 0) return null;

  const toggle = (id: string) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <PanelSection
      id="vantios-actions"
      title="Lo que VantiOS puede hacer por esta persona"
      hint="Solo funciona si además puede abrir la pestaña de la app."
    >
      <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
        {sections.map((section) => {
          const open = searching || opened.has(section.id);
          const on = section.rows.filter((row) => held.has(row.grantKey)).length;
          return (
            <div key={section.id}>
              <h4>
                {/* Not a <button>: a read-only set disables every button here, and opening a section changes nothing. */}
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`${section.title}, ${on} de ${section.rows.length} permitidas`}
                  aria-expanded={open}
                  aria-controls={`vantios-section-${section.id}`}
                  onClick={() => toggle(section.id)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    toggle(section.id);
                  }}
                  className="flex min-h-11 cursor-pointer items-center gap-2 bg-surface-alt px-3 py-2 text-sm font-semibold text-text-main transition-colors hover:bg-surface-workspace/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                >
                  <ChevronDown
                    aria-hidden="true"
                    className={`size-4 shrink-0 text-text-muted transition-transform ${open ? '' : '-rotate-90'}`}
                  />
                  <span className="min-w-0 flex-1">{section.title}</span>
                  <span
                    className={`shrink-0 rounded-full border border-border-subtle bg-surface px-2 py-0.5 text-xs ${on > 0 ? 'text-text-main' : 'text-text-muted'}`}
                  >
                    {on} de {section.rows.length}
                  </span>
                </span>
              </h4>
              <div id={`vantios-section-${section.id}`} hidden={!open} className="px-3 pb-1">
                {section.note ? <p className="pt-3 text-sm text-text-muted">{section.note}</p> : null}
                {section.rows.map((row) => (
                  <ActionSwitchRow
                    key={row.id}
                    id={row.id}
                    label={row.label}
                    hint={row.hint}
                    checked={held.has(row.grantKey)}
                    sensitive={row.sensitive}
                    onChange={(next) => onToggle(row.grantKey, next)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </PanelSection>
  );
}

/** The server or the network failed; a 4xx only means this organization or person has no VantiOS group. */
export function actionsFailed(query: ReturnType<typeof useVantiosActions>): boolean {
  return query.isError && !(query.error instanceof AdminApiError && query.error.status < 500);
}

/** The server said this organization has no VantiOS. A failure or a refusal says nothing about it. */
export function actionsAbsent(query: ReturnType<typeof useVantiosActions>): boolean {
  return query.isError && query.error instanceof AdminApiError && query.error.code === 'MODULE_NOT_LICENSED';
}
