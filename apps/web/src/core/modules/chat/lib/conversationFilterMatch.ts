/**
 * The filter panel of the console (every condition joined with AND): what the server list is asked
 * and what is left to filter the loaded rows.
 */

import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import {
  type FilterCriterion,
  isCriterionComplete,
} from '@/core/lib/filterOperators';
import { FOLDER_NONE_VALUE } from '@/core/modules/chat/lib/conversationFilterCatalog';

/**
 * What the list route can apply. `channel` and `folder` take several values, comma separated;
 * `folder` is ids and `none`, or `any` (in some folder).
 */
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

const CHANNELS = ['Whatsapp', 'Instagram', 'TikTok', 'Web', 'Email'];
/** «No está vacío» of the folder: any folder. */
const ANY_FOLDER = 'any';

function phoneNeedle(value: string): string {
  const trimmed = value.replace(/%/g, '').trim();
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 3 ? digits : trimmed;
}

function isComplete(criterion: FilterCriterion): boolean {
  const kind = KIND_BY_FIELD[criterion.field];
  return Boolean(kind) && isCriterionComplete(kind!, criterion.operator, criterion.value);
}

function listValues(value: string): string[] {
  return value.split(',').map((v) => v.trim()).filter(Boolean);
}

/** The values a row of a field with fixed values allows; `all` is no condition. */
type Allowed = string[] | 'all' | 'any';

/** `null`: the server cannot be asked this row. */
function allowedBy({ field, operator, value }: FilterCriterion): Allowed | null {
  if (field === 'folderId') {
    if (operator === '__null') return ['none'];
    if (operator === '__notnull') return ANY_FOLDER;
  }
  // The other fields always have a value: nothing is empty, everything is not.
  if (operator === '__notnull') return 'all';
  if (operator !== '__eq' && operator !== '__in') return null;
  const values = listValues(value);
  if (values.length === 0) return null;
  if (field === 'folderId') return values.map((v) => (v === FOLDER_NONE_VALUE ? 'none' : v));
  if (field === 'channel') return values.every((v) => CHANNELS.includes(v)) ? values : null;
  const flag = asBoolean(value);
  return flag == null ? null : [String(flag)];
}

/** What two conditions share; an empty list is a contradiction. */
function both(a: Allowed, b: Allowed): Allowed {
  if (a === 'all') return b;
  if (b === 'all') return a;
  if (a === ANY_FOLDER) return b === ANY_FOLDER ? b : b.filter((v) => v !== 'none');
  if (b === ANY_FOLDER) return a.filter((v) => v !== 'none');
  return a.filter((v) => b.includes(v));
}

/** The panel fields with fixed values: their list-route parameter and their filter key. */
const FIXED = [
  { field: 'channel', key: 'channel', param: 'channel' },
  { field: 'folderId', key: 'folder', param: 'folder' },
  { field: 'isHumanInTheLoop', key: 'hitl', param: 'is_hitl' },
  { field: 'needsHumanIntervention', key: 'priority', param: 'needs_human' },
  { field: 'isClosed', key: 'closed', param: 'is_closed' },
] as const;

/**
 * Splits the panel into what the list route answers (`filter`) and what only filters the loaded
 * rows (`extra`). `base` is what the view, the search and Arconte already send: a parameter is
 * never sent twice with another value, so a row that contradicts it stays local.
 */
export function splitListCriteria(
  criteria: FilterCriterion[],
  base: Record<string, string> = {},
): { filter: ConsoleListFilter; extra: FilterCriterion[] } {
  const filter: ConsoleListFilter = {};
  const extra = new Set<FilterCriterion>();
  const complete = criteria.filter(isComplete);

  for (const { field, key, param } of FIXED) {
    let allowed: Allowed = 'all';
    const asked: FilterCriterion[] = [];
    for (const criterion of complete.filter((c) => c.field === field)) {
      const values = allowedBy(criterion);
      if (values === null) extra.add(criterion);
      else {
        allowed = both(allowed, values);
        asked.push(criterion);
      }
    }
    if (allowed !== 'all' && base[param] !== undefined) allowed = both(allowed, [base[param]!]);
    if (allowed === 'all') continue;
    if (allowed !== ANY_FOLDER && allowed.length === 0) {
      asked.forEach((c) => extra.add(c));
      continue;
    }
    const value = allowed === ANY_FOLDER ? ANY_FOLDER : [...new Set(allowed)].join(',');
    if (key === 'channel' || key === 'folder') filter[key] = value;
    else filter[key] = value === 'true';
  }

  // Name and phone are a single substring each: the last «contiene» goes, else an exact value,
  // which narrows the list and is still compared on the loaded rows.
  for (const field of ['displayName', 'phoneNumber'] as const) {
    const key = field === 'displayName' ? 'name' : 'phone';
    let taken = false;
    const rows = complete.filter((c) => c.field === field).reverse();
    rows.sort((a, b) => Number(b.operator === '__like') - Number(a.operator === '__like'));
    for (const criterion of rows) {
      const { operator, value } = criterion;
      if (operator !== '__like' && operator !== '__eq') {
        extra.add(criterion);
        continue;
      }
      const needle = (
        operator === '__eq'
          ? value.trim()
          : field === 'phoneNumber'
            ? phoneNeedle(value)
            : value.replace(/%/g, '').trim()
      ).slice(0, 200);
      // A pattern of only wildcards matches everything.
      if (!needle) continue;
      if (taken || operator === '__eq') extra.add(criterion);
      if (!taken) filter[key] = needle;
      taken = true;
    }
  }
  return { filter, extra: criteria.filter((c) => extra.has(c)) };
}

/** The panel rows that say what `filter` says. */
export function criteriaFromListFilter(filter: ConsoleListFilter): FilterCriterion[] {
  const rows: FilterCriterion[] = [];
  const add = (
    id: string,
    field: string,
    value: string,
    operator: FilterCriterion['operator'] = value.includes(',') ? '__in' : '__eq',
  ) => rows.push({ id, field, operator, value });
  if (filter.channel) add('srv-channel', 'channel', filter.channel);
  if (filter.folder === ANY_FOLDER) add('srv-folder', 'folderId', '', '__notnull');
  else if (filter.folder) {
    const ids = filter.folder.split(',').map((v) => (v === 'none' ? FOLDER_NONE_VALUE : v));
    add('srv-folder', 'folderId', ids.join(','));
  }
  if (filter.hitl !== undefined) add('srv-hitl', 'isHumanInTheLoop', String(filter.hitl));
  if (filter.priority !== undefined) {
    add('srv-priority', 'needsHumanIntervention', String(filter.priority));
  }
  if (filter.closed !== undefined) add('srv-closed', 'isClosed', String(filter.closed));
  if (filter.name) add('srv-name', 'displayName', filter.name, '__like');
  if (filter.phone) add('srv-phone', 'phoneNumber', filter.phone, '__like');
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
 * The folders the server list is asked for: what the panel says about folders, else the one chosen
 * in the rail. `all` when the panel's folder rows cannot all be met: they filter the loaded rows.
 */
export function folderToAsk(chosen: FolderFilter, criteria: FilterCriterion[]): FolderFilter {
  const says = criteria.some((c) => c.field === 'folderId' && isComplete(c));
  return says ? (splitListCriteria(criteria).filter.folder ?? 'all') : chosen;
}

/** Everything one question to the server list takes from the panel and the folder rail. */
export function listAsk(
  chosen: FolderFilter,
  criteria: FilterCriterion[],
  base: Record<string, string> = {},
): {
  folder: FolderFilter;
  /** Panel parameters the view, the search and Arconte do not send already. */
  params: Record<string, string>;
  /** What the server answers and the rows on screen must still meet (a chat that is closed, leaves). */
  answered: FilterCriterion[];
  /** Filtered on the loaded rows only. */
  local: FilterCriterion[];
} {
  const { filter, extra } = splitListCriteria(criteria, base);
  const folder = folderToAsk(chosen, criteria);
  const sent: Record<string, string | boolean | undefined> = {
    channel: filter.channel,
    is_hitl: filter.hitl,
    needs_human: filter.priority,
    is_closed: filter.closed,
    name: filter.name,
    phone: filter.phone,
  };
  const params: Record<string, string> = {};
  for (const [param, value] of Object.entries(sent)) {
    if (value !== undefined && base[param] === undefined) params[param] = String(value);
  }
  // Name and phone are matched by the server's own rule, not again here.
  const answered = criteriaFromListFilter({
    ...filter,
    folder: folder === 'all' ? undefined : folder,
    name: undefined,
    phone: undefined,
  });
  return { folder, params, answered, local: extra };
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

  // One folder is a chip of the rail; several, or any, are none of them.
  const said = splitListCriteria(criteria).filter.folder;
  if (said) folder = said.includes(',') || said === ANY_FOLDER ? 'all' : said;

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
