import { useQuery } from '@tanstack/react-query';
import { ACTIONS_KEY, AdminApiError, vantiosAdmin } from './adminClient';

/**
 * Grants of VantiOS that are not write actions (S26): a normal grant like any other, included in
 * the administrator sets and assignable here. `tool.vantios-models:execute` opens Setup › VantiOS ›
 * Modelos; `tool.vantios-usage:execute` reads the consumption without administering (vantios/admin.rs); `tool.external-credentials:execute` opens Setup › Credenciales externas (S12, tenant-level, not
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
      'Cargar, reemplazar y quitar las claves de otros servicios. Nunca se muestran enteras: solo los últimos 4 caracteres. Además hace falta «Administrar Configuración».',
  },
  {
    grantKey: 'tool.vantios-models:execute',
    label: 'Modelos',
    description: 'Ver y cambiar los modelos de VantiOS. Además hace falta «Administrar Configuración».',
  },
  {
    grantKey: 'tool.vantios-usage:execute',
    label: 'Ver consumo',
    description:
      'Ver cuánto gasta el equipo con VantiOS, en «Consumo y topes». No deja cambiar el presupuesto ni los topes, y quien tiene «Administrar Configuración» ya lo ve sin este permiso. Además hace falta «Administrar Configuración».',
  },
  {
    grantKey: 'tool.vantios-conversations:execute',
    label: 'Conversaciones',
    description: 'Ver, abrir y exportar las conversaciones de otras personas para diagnosticarlas (cada apertura queda registrada). Además hace falta «Administrar Configuración».',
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

/** The server or the network failed; a 4xx only means this organization or person has no VantiOS group. */
export function actionsFailed(query: ReturnType<typeof useVantiosActions>): boolean {
  return query.isError && !(query.error instanceof AdminApiError && query.error.status < 500);
}

/** The server said this organization has no VantiOS. A failure or a refusal says nothing about it. */
export function actionsAbsent(query: ReturnType<typeof useVantiosActions>): boolean {
  return query.isError && query.error instanceof AdminApiError && query.error.code === 'MODULE_NOT_LICENSED';
}
