/**
 * Realistic payloads of the Rust chat API, typed by the typeshare package, and a
 * fetch stand-in for the only boundary the tests fake: the network.
 */

import { ChatAiState } from '@vantegrate/api-types';
import type {
  ChatOperatorsDto,
  ChatConversationDto,
  ChatFolderDto,
  ChatViewCountsDto,
} from '@vantegrate/api-types';

export const NOW = new Date().toISOString();

export function conversationDto(
  id: string,
  over: Partial<ChatConversationDto> = {},
): ChatConversationDto {
  return {
    id,
    sessionKey: `5493415550${id.length}${id.charCodeAt(id.length - 1)}`,
    phoneNumber: `5493415550${id.length}${id.charCodeAt(id.length - 1)}`,
    displayName: `Contacto ${id}`,
    channel: 'Whatsapp',
    isHumanInTheLoop: false,
    needsHumanIntervention: false,
    hadHumanIntervention: false,
    isClosed: false,
    lastMessageDate: NOW,
    lastMessagePreview: `hola ${id}`,
    isUnread: false,
    createdAt: NOW,
    callsEnabled: false,
    aiState: ChatAiState.Bot,
    ...over,
  };
}

export const COUNTS: ChatViewCountsDto = {
  mine: 2,
  unassigned: 3,
  assigned: 6,
  needsHuman: 1,
  withAgent: 4,
  unread: 1,
  open: 5,
};

export const FOLDER: ChatFolderDto = {
  id: '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a01',
  key: 'reclamos',
  label: 'Reclamos',
  sortOrder: 10,
  conversationCount: 2,
};

const ANA_ID = '0190f3c2-0000-7000-8000-000000000001';
const BRUNO_ID = '0190f3c2-0000-7000-8000-000000000002';

/** `GET /api/chat/operators`: the caller is Bruno. */
export const OPERATORS: ChatOperatorsDto = {
  operators: [
    { id: ANA_ID, name: 'Ana Molina', email: 'ana@acme.test' },
    { id: BRUNO_ID, name: 'Bruno Paz', email: 'bruno@acme.test' },
  ],
  currentUserId: BRUNO_ID,
};

export interface Reply {
  status?: number;
  body: unknown;
}

/** `Response`-like object, as the existing console tests build them. */
export function reply({ status = 200, body }: Reply) {
  return { ok: status < 400, status, json: async () => body };
}

export function problem(status: number, code: string, message: string) {
  return {
    status,
    body: { statusCode: status, error: 'Problem', message, code, type: 'about:blank', title: 'Problem', detail: message, instance: '/', traceId: 't', errors: [] },
  };
}
