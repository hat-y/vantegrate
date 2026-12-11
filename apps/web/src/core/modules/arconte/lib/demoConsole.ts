/**
 * Example people in the Arconte console when the tenant has no document conversations yet.
 * Each one sent an invoice on a different channel. Real conversations replace this list.
 */

import type {
  ArconteConsoleCounts,
  ArconteConversationDocuments,
  ArconteDocument,
  ChatAiState,
  ChatConversationDto,
  ChatMessageDto,
  ChatMessagePageDto,
} from '@vantegrate/api-types';
import type { ArconteFilters, ConsoleViewKey } from './console';
import { SUPPLIERS } from './purchasePrices';

const DEMO_PREFIX = 'demo-arconte-';

export function isDemoConversation(id: string): boolean {
  return id.startsWith(DEMO_PREFIX);
}

interface Example {
  id: string;
  name: string;
  channel: 'Whatsapp' | 'Email' | 'Web';
  contact: string;
  preview: string;
  at: string;
  status: 'review' | 'approved';
  code: string;
  supplier: string;
  total: string;
  source: 'whatsapp' | 'email' | 'upload';
  needsHuman?: boolean;
  inbound: string;
  reply: string;
}

const EXAMPLES: Example[] = [
  {
    id: `${DEMO_PREFIX}mariana`,
    name: 'Mariana López',
    channel: 'Whatsapp',
    contact: '+5491155500142',
    preview: 'Te mando la factura del asado, 180 kg.',
    at: '2026-12-10T14:20:00Z',
    status: 'review',
    code: 'ARC-000228',
    supplier: SUPPLIERS.litoral.name,
    total: '2389266.00',
    source: 'whatsapp',
    inbound: 'Hola, te mando la factura del asado, 180 kg.',
    reply: 'La recibimos. Quedó en revisión.',
  },
  {
    id: `${DEMO_PREFIX}ricardo`,
    name: 'Ricardo Paz',
    channel: 'Email',
    contact: 'ricardo.paz@carnespampeanas.com.ar',
    preview: 'Adjunto la factura de esta semana.',
    at: '2026-12-10T13:05:00Z',
    status: 'review',
    code: 'ARC-000231',
    supplier: SUPPLIERS.pampeanas.name,
    total: '1865400.00',
    source: 'email',
    inbound: 'Buen día, adjunto la factura de esta semana.',
    reply: 'Llegó el correo. La factura ya está en Arconte.',
  },
  {
    id: `${DEMO_PREFIX}lucia`,
    name: 'Lucía Ferreyra',
    channel: 'Web',
    contact: 'lucia.ferreyra',
    preview: 'Subí la factura del pollo entero.',
    at: '2026-12-09T18:40:00Z',
    status: 'approved',
    code: 'ARC-000240',
    supplier: SUPPLIERS.avicola.name,
    total: '974300.00',
    source: 'upload',
    inbound: 'Subí la factura del pollo entero por la web.',
    reply: 'La factura quedó aprobada.',
  },
  {
    id: `${DEMO_PREFIX}diego`,
    name: 'Diego Álvarez',
    channel: 'Whatsapp',
    contact: '+5491155502288',
    preview: 'Les dejo la factura: el asado subió.',
    at: '2026-12-09T11:15:00Z',
    status: 'review',
    code: 'ARC-000244',
    supplier: SUPPLIERS.austral.name,
    total: '1542200.00',
    source: 'whatsapp',
    needsHuman: true,
    inbound: 'Les dejo la factura. El asado subió respecto de la anterior.',
    reply: 'La estamos comparando con el precio anterior.',
  },
];

function conversationOf(example: Example): ChatConversationDto {
  return {
    id: example.id,
    sessionKey: example.contact,
    phoneNumber: example.channel === 'Email' ? '' : example.contact,
    displayName: example.name,
    channel: example.channel,
    isHumanInTheLoop: false,
    needsHumanIntervention: example.needsHuman === true,
    hadHumanIntervention: false,
    isClosed: false,
    lastMessageDate: example.at,
    lastMessagePreview: example.preview,
    isUnread: example.needsHuman === true,
    createdAt: example.at,
    callsEnabled: false,
    // api-types ships types only, so the enum values are written as their strings.
    aiState: (example.needsHuman ? 'paused' : 'bot') as ChatAiState,
    latestDocument: {
      id: `${example.id}-doc`,
      code: example.code,
      status: example.status,
      supplierName: example.supplier,
    },
    documentCount: 1,
  };
}

function messagesOf(example: Example): ChatMessageDto[] {
  const inboundId = `${example.id}-in`;
  return [
    {
      id: inboundId,
      conversationId: example.id,
      text: example.inbound,
      isInbound: true,
      isAgentMessage: false,
      isHumanMessage: false,
      displayName: example.name,
      sentDate: example.at,
      source: 'channel',
    },
    {
      id: `${example.id}-out`,
      conversationId: example.id,
      text: example.reply,
      isInbound: false,
      isAgentMessage: true,
      isHumanMessage: false,
      sentDate: example.at,
      source: 'bot',
    },
  ];
}

function documentOf(example: Example): ArconteDocument {
  const inboundId = `${example.id}-in`;
  return {
    id: `${example.id}-doc`,
    code: example.code,
    status: example.status,
    source: example.source,
    sourceReference: `${example.id}:${inboundId}`,
    fileName: `${example.code}.pdf`,
    supplierName: example.supplier,
    supplierForeign: false,
    buyerName: 'CLISA',
    currency: 'ARS',
    totalAmount: example.total,
    fieldConfidence: {},
    correctedFields: [],
    humanTouched: false,
    alertCount: 0,
    validation: [],
    alerts: [],
    createdAt: example.at,
    updatedAt: example.at,
  };
}

const CONVERSATIONS = EXAMPLES.map(conversationOf);

export function demoConsoleCounts(): ArconteConsoleCounts {
  return {
    all: CONVERSATIONS.length,
    review: CONVERSATIONS.filter((row) => row.latestDocument?.status === 'review').length,
    error: CONVERSATIONS.filter((row) => row.latestDocument?.status === 'error').length,
    approved: CONVERSATIONS.filter((row) => row.latestDocument?.status === 'approved').length,
    mine: 0,
    exported: CONVERSATIONS.filter((row) => row.latestDocument?.status === 'exported').length,
  };
}

function matchesView(row: ChatConversationDto, view: string): boolean {
  const status = row.latestDocument?.status;
  if (view === 'review') return status === 'review';
  if (view === 'error') return status === 'error';
  if (view === 'approved') return status === 'approved';
  if (view === 'exported') return status === 'exported';
  if (view === 'mine') return false;
  return true;
}

function matchesFilters(row: ChatConversationDto, filters: ArconteFilters, search: string): boolean {
  if (filters.canal && row.channel !== filters.canal) return false;
  if (filters.estado && row.latestDocument?.status !== filters.estado) return false;
  const supplier = filters.proveedor.trim().toLowerCase();
  if (supplier && !(row.latestDocument?.supplierName ?? '').toLowerCase().includes(supplier)) return false;
  if (!search) return true;
  const haystack = `${row.displayName ?? ''} ${row.lastMessagePreview ?? ''} ${row.latestDocument?.code ?? ''} ${row.latestDocument?.supplierName ?? ''}`.toLowerCase();
  return haystack.includes(search.toLowerCase());
}

/** The example page for an empty Arconte inbox, already narrowed by the view, filters and search. */
export function demoConsolePage(view: ConsoleViewKey | string, filters: ArconteFilters, search = ''): {
  conversations: ChatConversationDto[];
} {
  const term = search.trim();
  return {
    conversations: CONVERSATIONS.filter(
      (row) => matchesView(row, term ? 'all' : view) && matchesFilters(row, filters, term),
    ),
  };
}

export function demoConversation(id: string): ChatConversationDto | null {
  return CONVERSATIONS.find((row) => row.id === id) ?? null;
}

export function demoMessages(id: string, since?: string): ChatMessagePageDto | null {
  const example = EXAMPLES.find((row) => row.id === id);
  if (!example) return null;
  const messages = messagesOf(example).filter((message) => !since || message.sentDate > since);
  return { messages };
}

export function demoDocuments(id: string): ArconteConversationDocuments | null {
  const example = EXAMPLES.find((row) => row.id === id);
  if (!example) return null;
  return { documents: [documentOf(example)] };
}
