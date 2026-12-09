/**
 * Pure model for the compact chat console: views, status tags, layout maths.
 * No React, no I/O — everything here is unit-testable.
 */

import type { Conversation } from '@/custom/lib/chatClient';

// ---------------------------------------------------------------------------
// Views (view bar)
// ---------------------------------------------------------------------------

export type ChatViewKey =
  | 'all'
  | 'open'
  | 'needs'
  | 'agent'
  // Extension point (T61): these need assignment / read-marker data.
  | 'mine'
  | 'unassigned'
  | 'unread';

/**
 * Fields the backend will add in T61 (assignment + per-user read marker).
 * They do not exist today; every reader goes through `conversationExtras`
 * so wiring T61 is a change in this file and in `CHAT_DATA_CAPABILITIES`.
 */
export interface ConversationExtras {
  isUnread?: boolean;
  assignedToMe?: boolean;
  assigneeName?: string | null;
  assigneeInitials?: string | null;
}

export function conversationExtras(c: Conversation): ConversationExtras {
  return c as Conversation & ConversationExtras;
}

/** Flip these when T61 exposes the data. No view below is shown while false. */
export const CHAT_DATA_CAPABILITIES = {
  assignment: false,
  readMarker: false,
} as const;

export interface ChatViewDef {
  key: ChatViewKey;
  label: string;
  requires?: keyof typeof CHAT_DATA_CAPABILITIES;
  match: (c: Conversation) => boolean;
}

const open = (c: Conversation) => !c.isClosed;

/**
 * Display order. Views with `requires` are the T61 EXTENSION POINT: declared
 * here, hidden until their capability in `CHAT_DATA_CAPABILITIES` is true.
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
    match: (c) => open(c) && !conversationExtras(c).assigneeName,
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
