/**
 * Apply FilterPanel criteria (AND) to a Conversation.
 */

import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import {
  type FilterCriterion,
  isCriterionComplete,
} from '@/core/lib/filterOperators';
import { FOLDER_NONE_VALUE } from '@/core/modules/chat/lib/conversationFilterCatalog';

/** The list-route slice of a filter panel: one value per field the API can apply. */
export interface ConsoleListFilter {
  channel?: string;
  folder?: string;
  hitl?: boolean;
  priority?: boolean;
  closed?: boolean;
  name?: string;
  phone?: string;
}

function fieldValue(c: Conversation, apiName: string): unknown {
  switch (apiName) {
    case 'channel':
      return c.channel;
    case 'isHumanInTheLoop':
      return c.isHumanInTheLoop;
    case 'needsHumanIntervention':
      return c.needsHumanIntervention;
    case 'isClosed':
      return c.isClosed;
    case 'folderId':
      return c.folderId ?? FOLDER_NONE_VALUE;
    case 'displayName':
      return c.displayName ?? '';
    case 'phoneNumber':
      return c.phoneNumber ?? '';
    default:
      return undefined;
  }
}

function asBoolean(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return null;
}

function matchesOne(c: Conversation, criterion: FilterCriterion): boolean {
  const raw = fieldValue(c, criterion.field);
  const op = criterion.operator;
  const val = criterion.value.trim();

  if (op === '__null') {
    if (criterion.field === 'folderId') {
      return c.folderId == null;
    }
    if (typeof raw === 'string') return raw.trim() === '';
    return raw == null;
  }
  if (op === '__notnull') {
    if (criterion.field === 'folderId') {
      return c.folderId != null;
    }
    if (typeof raw === 'string') return raw.trim() !== '';
    return raw != null;
  }

  if (op === '__like') {
    const hay = String(raw ?? '').toLowerCase();
    const needle = val.replace(/%/g, '').toLowerCase();
    return needle.length === 0 ? true : hay.includes(needle);
  }

  if (op === '__eq') {
    if (criterion.field === 'isHumanInTheLoop' ||
      criterion.field === 'needsHumanIntervention' ||
      criterion.field === 'isClosed') {
      const want = asBoolean(val);
      const have = asBoolean(raw);
      return want != null && have != null && want === have;
    }
    if (criterion.field === 'folderId') {
      if (val === FOLDER_NONE_VALUE) return c.folderId == null;
      return c.folderId === val;
    }
    return String(raw ?? '') === val;
  }

  if (op === '__in') {
    const options = val
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (criterion.field === 'folderId') {
      return options.some((opt) =>
        opt === FOLDER_NONE_VALUE ? c.folderId == null : c.folderId === opt,
      );
    }
    return options.includes(String(raw ?? ''));
  }

  // Unsupported ops for chat catalog → ignore (do not exclude)
  return true;
}

/** Kind map for completeness checks (must match catalog). */
const KIND_BY_FIELD: Record<string, string> = {
  channel: 'picklist',
  isHumanInTheLoop: 'boolean',
  needsHumanIntervention: 'boolean',
  isClosed: 'boolean',
  folderId: 'picklist',
  displayName: 'text',
  phoneNumber: 'text',
};

const CHANNELS = new Set(['Whatsapp', 'Instagram', 'TikTok', 'Web', 'Email']);

function oneValue(value: string): string | null {
  const parts = value.split(',').map((v) => v.trim()).filter(Boolean);
  return parts.length === 1 ? parts[0] : null;
}

function phoneNeedle(value: string): string {
  const trimmed = value.replace(/%/g, '').trim();
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 3 ? digits : trimmed;
}

/**
 * Criteria the list route can apply (`channel`, `folder`, the three flags, name, phone).
 * Anything else (`__in` of several values, `__null`, a second copy of the same field) stays
 * client-side, on the loaded page.
 */
export function splitListCriteria(criteria: FilterCriterion[]): {
  filter: ConsoleListFilter;
  extra: FilterCriterion[];
} {
  const filter: ConsoleListFilter = {};
  const extra: FilterCriterion[] = [];
  const taken = new Set<string>();
  for (const criterion of [...criteria].reverse()) {
    const kind = KIND_BY_FIELD[criterion.field];
    if (!kind || !isCriterionComplete(kind, criterion.operator, criterion.value)) {
      extra.push(criterion);
      continue;
    }
    const piece = serverPiece(criterion);
    if (!piece || taken.has(piece.field)) {
      extra.push(criterion);
      continue;
    }
    taken.add(piece.field);
    Object.assign(filter, piece.patch);
  }
  extra.reverse();
  return { filter, extra };
}

function serverPiece(
  criterion: FilterCriterion,
): { field: string; patch: ConsoleListFilter } | null {
  const op = criterion.operator;
  if (op !== '__eq' && op !== '__in' && op !== '__like') return null;
  const single = oneValue(criterion.value.replace(/%/g, ''));
  if (
    criterion.field === 'channel' &&
    (op === '__eq' || op === '__in') &&
    single &&
    CHANNELS.has(single)
  ) {
    return { field: 'channel', patch: { channel: single } };
  }
  if (criterion.field === 'folderId' && (op === '__eq' || op === '__in') && single) {
    return {
      field: 'folderId',
      patch: { folder: single === FOLDER_NONE_VALUE ? 'none' : single },
    };
  }
  if (op !== '__eq' && op !== '__like') return null;
  if (criterion.field === 'isHumanInTheLoop' && op === '__eq') {
    const want = asBoolean(criterion.value);
    return want == null ? null : { field: criterion.field, patch: { hitl: want } };
  }
  if (criterion.field === 'needsHumanIntervention' && op === '__eq') {
    const want = asBoolean(criterion.value);
    return want == null ? null : { field: criterion.field, patch: { priority: want } };
  }
  if (criterion.field === 'isClosed' && op === '__eq') {
    const want = asBoolean(criterion.value);
    return want == null ? null : { field: criterion.field, patch: { closed: want } };
  }
  if (criterion.field === 'displayName' && single) {
    return { field: 'displayName', patch: { name: single.slice(0, 200) } };
  }
  if (criterion.field === 'phoneNumber') {
    const needle = phoneNeedle(criterion.value);
    return needle ? { field: 'phoneNumber', patch: { phone: needle.slice(0, 200) } } : null;
  }
  return null;
}

/** The panel rows that round-trip through the URL. */
export function criteriaFromListFilter(filter: ConsoleListFilter): FilterCriterion[] {
  const rows: FilterCriterion[] = [];
  if (filter.channel) {
    rows.push({ id: 'srv-channel', field: 'channel', operator: '__eq', value: filter.channel });
  }
  if (filter.folder) {
    rows.push({
      id: 'srv-folder',
      field: 'folderId',
      operator: '__eq',
      value: filter.folder === 'none' ? FOLDER_NONE_VALUE : filter.folder,
    });
  }
  if (filter.hitl !== undefined) {
    rows.push({ id: 'srv-hitl', field: 'isHumanInTheLoop', operator: '__eq', value: String(filter.hitl) });
  }
  if (filter.priority !== undefined) {
    rows.push({
      id: 'srv-priority',
      field: 'needsHumanIntervention',
      operator: '__eq',
      value: String(filter.priority),
    });
  }
  if (filter.closed !== undefined) {
    rows.push({ id: 'srv-closed', field: 'isClosed', operator: '__eq', value: String(filter.closed) });
  }
  if (filter.name) {
    rows.push({ id: 'srv-name', field: 'displayName', operator: '__like', value: filter.name });
  }
  if (filter.phone) {
    rows.push({ id: 'srv-phone', field: 'phoneNumber', operator: '__like', value: filter.phone });
  }
  return rows;
}

export function conversationMatchesCriteria(
  conversation: Conversation,
  criteria: FilterCriterion[],
): boolean {
  const complete = criteria.filter((c) => {
    const kind = KIND_BY_FIELD[c.field];
    return kind ? isCriterionComplete(kind, c.operator, c.value) : false;
  });
  if (complete.length === 0) return true;
  return complete.every((c) => matchesOne(conversation, c));
}

export type StatusFilter = 'all' | 'unassigned' | 'priority';
export type FolderFilter = 'all' | 'none' | string;

/**
 * The folder the server list can be asked for: the chosen one, unless the panel
 * holds another folder criterion (those filter the loaded rows only).
 */
export function folderToAsk(chosen: FolderFilter, criteria: FilterCriterion[]): FolderFilter {
  const value = chosen === 'none' ? FOLDER_NONE_VALUE : chosen;
  const other = criteria.some(
    (c) =>
      c.field === 'folderId' &&
      isCriterionComplete(KIND_BY_FIELD.folderId!, c.operator, c.value) &&
      !((c.operator === '__eq' || c.operator === '__in') && c.value.trim() === value),
  );
  return other ? 'all' : chosen;
}

/**
 * Derive chip state from applied criteria (last overlapping criterion wins).
 * Criteria that don't touch chip dimensions leave chips unchanged.
 */
export function chipsFromCriteria(
  criteria: FilterCriterion[],
  prev: { status: StatusFilter; folder: FolderFilter },
): { status: StatusFilter; folder: FolderFilter } {
  let status = prev.status;
  let folder = prev.folder;

  for (const c of criteria) {
    const kind = KIND_BY_FIELD[c.field];
    if (!kind || !isCriterionComplete(kind, c.operator, c.value)) continue;

    if (c.field === 'needsHumanIntervention' && c.operator === '__eq') {
      const want = asBoolean(c.value);
      if (want === true) status = 'priority';
      else if (want === false && status === 'priority') status = 'all';
    }
    if (c.field === 'isHumanInTheLoop' && c.operator === '__eq') {
      const want = asBoolean(c.value);
      if (want === false) status = 'unassigned';
      else if (want === true && status === 'unassigned') status = 'all';
    }
    if (c.field === 'folderId' && (c.operator === '__eq' || c.operator === '__in')) {
      const first = c.value.split(',')[0]?.trim() ?? '';
      if (first === FOLDER_NONE_VALUE) folder = 'none';
      else if (first) folder = first;
    }
  }

  return { status, folder };
}

/**
 * When a status/folder chip changes, drop conflicting criteria and inject
 * the chip's equivalent criterion (or clear that dimension).
 */
export function criteriaFromChipChange(
  criteria: FilterCriterion[],
  change:
    | { kind: 'status'; value: StatusFilter }
    | { kind: 'folder'; value: FolderFilter },
): FilterCriterion[] {
  if (change.kind === 'status') {
    let next = criteria.filter(
      (c) =>
        c.field !== 'needsHumanIntervention' && c.field !== 'isHumanInTheLoop',
    );
    if (change.value === 'priority') {
      next = [
        ...next,
        {
          id: 'chip-priority',
          field: 'needsHumanIntervention',
          operator: '__eq',
          value: 'true',
        },
      ];
    } else if (change.value === 'unassigned') {
      next = [
        ...next,
        {
          id: 'chip-unassigned',
          field: 'isHumanInTheLoop',
          operator: '__eq',
          value: 'false',
        },
      ];
    }
    return next;
  }

  let next = criteria.filter((c) => c.field !== 'folderId');
  if (change.value === 'none') {
    next = [
      ...next,
      {
        id: 'chip-folder-none',
        field: 'folderId',
        operator: '__eq',
        value: FOLDER_NONE_VALUE,
      },
    ];
  } else if (change.value !== 'all') {
    next = [
      ...next,
      {
        id: `chip-folder-${change.value}`,
        field: 'folderId',
        operator: '__eq',
        value: change.value,
      },
    ];
  }
  return next;
}
