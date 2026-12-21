/**
 * Synthetic FieldDefinition catalog for Chat Console conversation filters.
 * Not a registry object — shapes enough for FilterPanel (kind + picklist config).
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import type { ChatFolder } from '@/core/modules/chat/lib/chatClient';

const SYNTH_OBJECT_ID = 'chat-conversation';
const NOW = '1970-01-01T00:00:00.000Z';

function field(
  partial: Pick<FieldDefinition, 'apiName' | 'label' | 'kind' | 'displayOrder'> & {
    config?: unknown;
  },
): FieldDefinition {
  return {
    id: `chat-field-${partial.apiName}`,
    objectId: SYNTH_OBJECT_ID,
    apiName: partial.apiName,
    label: partial.label,
    kind: partial.kind,
    required: false,
    isUnique: false,
    defaultValue: null,
    config: partial.config ?? null,
    isIndexed: true,
    isActive: true,
    displayOrder: partial.displayOrder,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Sentinel picklist value for conversations with no folder. */
export const FOLDER_NONE_VALUE = '__none__';

export function buildConversationFilterFields(
  folders: ChatFolder[] = [],
): FieldDefinition[] {
  const folderOptions = [
    { value: FOLDER_NONE_VALUE, label: 'Sin carpeta' },
    ...folders
      .filter((f) => !f.archivedAt)
      .map((f) => ({ value: f.id, label: f.label })),
  ];

  return [
    field({
      apiName: 'channel',
      label: 'Canal',
      kind: 'picklist',
      displayOrder: 10,
      config: {
        options: [
          { value: 'Whatsapp', label: 'WhatsApp' },
          { value: 'Instagram', label: 'Instagram' },
          { value: 'TikTok', label: 'TikTok' },
          { value: 'Email', label: 'Correo' },
          { value: 'Web', label: 'Web' },
        ],
      },
    }),
    field({
      apiName: 'isHumanInTheLoop',
      label: 'Tomado por humano',
      kind: 'boolean',
      displayOrder: 20,
    }),
    field({
      apiName: 'needsHumanIntervention',
      label: 'Prioridad',
      kind: 'boolean',
      displayOrder: 30,
    }),
    field({
      apiName: 'isClosed',
      label: 'Cerrada',
      kind: 'boolean',
      displayOrder: 40,
    }),
    field({
      apiName: 'folderId',
      label: 'Carpeta',
      kind: 'picklist',
      displayOrder: 50,
      config: { options: folderOptions },
    }),
    field({
      apiName: 'displayName',
      label: 'Nombre',
      kind: 'text',
      displayOrder: 60,
    }),
    field({
      apiName: 'phoneNumber',
      label: 'Teléfono',
      kind: 'text',
      displayOrder: 70,
    }),
  ];
}
