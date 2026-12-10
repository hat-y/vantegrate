/**
 * Pure model for the compact chat console: views, status tags, layout maths.
 * No React, no I/O — everything here is unit-testable.
 */

import type { ChatViewCountsDto } from '@vantegrate/api-types';
import type { Conversation } from '@/core/modules/chat/lib/chatClient';

// ---------------------------------------------------------------------------
// Views (view bar)
// ---------------------------------------------------------------------------

export type ChatViewKey =
  | 'all'
  | 'open'
  | 'needs'
  | 'agent'
  // T61: assignment and read-marker views.
  | 'mine'
  | 'unassigned'
  // Assigned to any operator (list filter `assigned=true`).
  | 'team'
  | 'unread'
  // Closed conversations (list filter `is_closed=true`).
  | 'closed';

/**
 * Fields the console list adds to a conversation from the T61 DTO (assignment +
 * per-user read marker). Every reader goes through `conversationExtras`.
 */
export interface ConversationExtras {
  isUnread?: boolean;
  /** Set only on rows fetched with `assigned_to=me` (the API has no "me" id). */
  assignedToMe?: boolean;
  assigneeId?: string | null;
  assigneeName?: string | null;
  assigneeInitials?: string | null;
}

export function conversationExtras(c: Conversation): ConversationExtras {
  return c as Conversation & ConversationExtras;
}

/** The T61 API exposes assignment and the read marker: no view is hidden. */
export const CHAT_DATA_CAPABILITIES = {
  assignment: true,
  readMarker: true,
} as const;

/** Count the API reports for a view; "Todas" shows every open conversation (`open`, D63). */
export function viewCount(key: ChatViewKey, counts: ChatViewCountsDto): number | null {
  switch (key) {
    case 'all':
    case 'open':
      return counts.open;
    case 'needs':
      return counts.needsHuman;
    case 'agent':
      return counts.withAgent;
    case 'mine':
      return counts.mine;
    case 'unassigned':
      return counts.unassigned;
    case 'team':
      return counts.assigned;
    case 'unread':
      return counts.unread;
    case 'closed':
      // The counts API has no closed total: the bar shows no number.
      return null;
  }
}

export interface ChatViewDef {
  key: ChatViewKey;
  label: string;
  requires?: keyof typeof CHAT_DATA_CAPABILITIES;
  match: (c: Conversation) => boolean;
}

const open = (c: Conversation) => !c.isClosed;

/**
 * Display order. A view with `requires` is hidden while its capability in
 * `CHAT_DATA_CAPABILITIES` is false.
 */
const ALL_VIEWS: ChatViewDef[] = [
  { key: 'all', label: 'Todas', match: () => true },
  {
    key: 'mine',
    label: 'Mías',
    requires: 'assignment',
    match: (c) => open(c) && conversationExtras(c).assignedToMe === true,
  },
  {
    key: 'unassigned',
    label: 'Sin asignar',
    requires: 'assignment',
    match: (c) => open(c) && !conversationExtras(c).assigneeId,
  },
  {
    key: 'needs',
    label: 'Necesitan persona',
    match: (c) => open(c) && c.needsHumanIntervention,
  },
  {
    key: 'agent',
    label: 'Con el agente',
    match: (c) => open(c) && !c.isHumanInTheLoop,
  },
  {
    key: 'unread',
    label: 'No leídas',
    requires: 'readMarker',
    match: (c) => open(c) && conversationExtras(c).isUnread === true,
  },
  { key: 'open', label: 'Abiertas', match: open },
  { key: 'closed', label: 'Cerradas', match: (c) => c.isClosed },
  {
    key: 'team',
    label: 'Equipo',
    requires: 'assignment',
    match: (c) => open(c) && !!conversationExtras(c).assigneeId,
  },
];

export function availableViews(
  capabilities: Record<keyof typeof CHAT_DATA_CAPABILITIES, boolean> = CHAT_DATA_CAPABILITIES,
): ChatViewDef[] {
  return ALL_VIEWS.filter((v) => !v.requires || capabilities[v.requires]);
}

// ---------------------------------------------------------------------------
// Thread header status tags
// ---------------------------------------------------------------------------

export interface StatusTag {
  key: 'closed' | 'needs' | 'human' | 'agent';
  label: string;
}

/** Most urgent first. The header shows `[0]` and a "+N" chip for the rest. */
export function conversationStatuses(c: {
  isClosed: boolean;
  needsHumanIntervention: boolean;
  isHumanInTheLoop: boolean;
}): StatusTag[] {
  if (c.isClosed) return [{ key: 'closed', label: 'Cerrada' }];
  const tags: StatusTag[] = [];
  if (c.needsHumanIntervention) {
    tags.push({ key: 'needs', label: 'Necesita persona' });
  }
  tags.push(
    c.isHumanInTheLoop
      ? { key: 'human', label: 'Atiende una persona' }
      : { key: 'agent', label: 'Con el agente' },
  );
  return tags;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export const LIST_MIN = 300;
export const LIST_DEFAULT = 360;
export const THREAD_MIN = 448;
export const VIEW_BAR_OPEN = 216;
export const VIEW_BAR_RAIL = 68;
export const DIVIDER_W = 12;
export const DRAWER_W = 480;
export const DRAWER_GAP = 8;
export const KEY_STEP = 16;

export function hasOpenThread(pathname: string | null): boolean {
  return !!pathname && /\/sellium\/chat-console\/[^/]+/.test(pathname);
}

/** Largest list width that still leaves `THREAD_MIN` for the thread. */
export function listWidthMax(args: {
  frameWidth: number;
  viewBarWidth: number;
  drawerPushWidth: number;
}): number {
  const { frameWidth, viewBarWidth, drawerPushWidth } = args;
  return Math.max(
    LIST_MIN,
    frameWidth - viewBarWidth - DIVIDER_W - drawerPushWidth - THREAD_MIN,
  );
}

export function clampListWidth(value: number, max: number): number {
  return Math.min(Math.max(Math.round(value), LIST_MIN), max);
}

/** Tablet keeps a fixed list: clamp(280, 30%, 320). */
export function tabletListWidth(frameWidth: number): number {
  return Math.min(320, Math.max(280, Math.round(frameWidth * 0.3)));
}

// ---------------------------------------------------------------------------
// Thread messages
// ---------------------------------------------------------------------------

export type MessageRole = 'client' | 'bot' | 'human' | 'system';

export const MESSAGE_ROLE_LABEL: Record<Exclude<MessageRole, 'system'>, string> = {
  client: 'Cliente',
  bot: 'Agente IA',
  human: 'Humano',
};

/** Who wrote a message, from the API flags (`source` decides system lines). */
export function messageRole(m: {
  source: string;
  isInbound: boolean;
  isHumanMessage: boolean;
}): MessageRole {
  if (m.source === 'system') return 'system';
  if (m.isInbound) return 'client';
  return m.isHumanMessage || m.source === 'human' ? 'human' : 'bot';
}
