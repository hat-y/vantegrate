'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { ActionSwitchRow } from '@/core/setup/components/permission-set-detail/ActionSwitchRow';
import { ActionGroup } from '@/core/setup/components/permission-set-detail/presentation/AppGrid';
import { PanelSection } from '@/core/setup/components/permission-set-detail/presentation/PanelSection';
import { ACTIONS_KEY, vantiosAdmin } from './adminClient';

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
    label: 'VantiOS · Modelos',
    description: 'Ver y cambiar los modelos de VantiOS',
  },
  {
    grantKey: 'tool.vantios-conversations:execute',
    label: 'VantiOS · Conversaciones',
    description: 'Ver, abrir y exportar las conversaciones de otras personas para diagnosticarlas (cada apertura queda auditada)',
  },
  {
    grantKey: 'tool.vantios-knowledge:execute',
    label: 'VantiOS · Conocimiento',
    description: 'Consultar la base de conocimiento (Vantegrate y de tu organización)',
  },
  {
    grantKey: 'tool.vantios-attachments:execute',
    label: 'VantiOS · Adjuntar archivos',
    description:
      'Adjuntar imágenes, PDF, Word y texto a un mensaje de VantiOS. Funciona solo si la organización permite adjuntos en Ajustes',
  },
  {
    grantKey: 'tool.vantios-voice:execute',
    label: 'VantiOS · Notas de voz',
    description:
      'Mandar notas de voz a VantiOS: se transcriben una sola vez y el audio se descarta. Funciona solo si la organización permite notas de voz en Ajustes',
  },
  {
    grantKey: 'tool.vantios-arconte-read:execute',
    label: 'VantiOS · Consultar Arconte',
    description:
      'Que VantiOS consulte documentos, estadísticas y precios de compra de Arconte. VantiOS solo puede leer lo que el permiso de la pantalla ya permite',
  },
  {
    grantKey: 'tool.vantios-sellium-read:execute',
    label: 'VantiOS · Consultar Sellium',
    description:
      'Que VantiOS consulte el panel y las ventas de Sellium. VantiOS solo puede leer lo que el permiso de la pantalla ya permite',
  },
  {
    grantKey: 'tool.vantios-console-read:execute',
    label: 'VantiOS · Consultar la consola de chat',
    description:
      'Que VantiOS lea el panel de la consola, resuma y busque conversaciones. Las acciones de la consola (asignar, cerrar, reabrir, tomar o devolver el control) necesitan este permiso para encontrar la conversación. VantiOS solo puede leer lo que el permiso de la pantalla ya permite',
  },
  {
    grantKey: 'tool.vantios-records-read:execute',
    label: 'VantiOS · Consultar registros',
    description:
      'Que VantiOS describa objetos y liste o lea registros. Las acciones sobre registros necesitan este permiso para encontrarlos. VantiOS solo puede leer lo que el permiso de la pantalla ya permite',
  },
  {
    grantKey: 'tool.vantios-users-read:execute',
    label: 'VantiOS · Consultar usuarios',
    description:
      'Que VantiOS liste y consulte usuarios de la organización. Solo funciona si la persona también tiene permiso de administración en Setup',
  },
  {
    grantKey: 'tool.vantios-visual-stats:execute',
    label: 'VantiOS · Estadísticas visuales',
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

export interface VantiosActionGrantsPaneProps {
  /** The catalogue of write actions (the editor loads it once and shares it with the summary). */
  actions: ReadonlyArray<VantiosActionDto>;
  /** The grants of the draft. */
  grants: ReadonlyArray<string>;
  /** Text typed in the search of «Apps y acciones»; empty shows everything. */
  query?: string;
  disabled?: boolean;
  onToggle: (grantKey: string, on: boolean) => void;
}

/**
 * «Lo que VantiOS puede hacer por esta persona»: one switch per write action of the assistant.
 * Each is its own grant `tool.vantios-<app>-<action>:execute`; VantiOS offers the action only to
 * someone who holds it AND can open the tab of the app. The grant key is only the tooltip.
 */
export function VantiosActionGrantsPane({
  actions,
  grants,
  query = '',
  disabled = false,
  onToggle,
}: VantiosActionGrantsPaneProps) {
  const held = new Set(grants);
  const { settings, groups } = filterVantiosRows(actions, query);

  if (settings.length === 0 && groups.length === 0) return null;

  return (
    <PanelSection
      id="vantios-actions"
      title="Lo que VantiOS puede hacer por esta persona"
      hint="Solo funciona si además puede abrir la pestaña de la app."
    >
      {settings.length > 0 ? (
        <ActionGroup title="Funciones y consultas">
          {settings.map((item) => (
            <ActionSwitchRow
              key={item.grantKey}
              id={`vantios-${item.grantKey}`}
              label={item.label}
              hint={item.description}
              checked={held.has(item.grantKey)}
              disabled={disabled}
              title={item.grantKey}
              onChange={(on) => onToggle(item.grantKey, on)}
            />
          ))}
        </ActionGroup>
      ) : null}
      {groups.map((group) => (
        <ActionGroup key={group.app} title={group.label}>
          {group.items.map((action) => (
            <ActionSwitchRow
              key={action.key}
              id={`vantios-${action.key}`}
              label={action.label}
              hint={action.reversible ? action.description : `${action.description} No se puede deshacer.`}
              checked={held.has(action.grantKey)}
              disabled={disabled}
              sensitive={!action.reversible}
              title={`${action.grantKey} · además necesita ${action.requiredCapability}`}
              onChange={(on) => onToggle(action.grantKey, on)}
            />
          ))}
        </ActionGroup>
      ))}
    </PanelSection>
  );
}
