import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import {
  conversationMatchesCriteria,
  chipsFromCriteria,
  criteriaFromChipChange,
  criteriaFromListFilter,
  splitListCriteria,
  listAsk,
} from '@/core/modules/chat/lib/conversationFilterMatch';
import { FOLDER_NONE_VALUE, buildConversationFilterFields } from '@/core/modules/chat/lib/conversationFilterCatalog';
import type { FilterCriterion } from '@/core/lib/filterOperators';

function conv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: '1',
    manyChatId: 'm1',
    phoneNumber: '+549111',
    subscriberId: 's1',
    displayName: 'Ana',
    channel: 'Whatsapp',
    isHumanInTheLoop: false,
    needsHumanIntervention: false,
    hadHumanIntervention: false,
    isClosed: false,
    closedAt: null,
    lastMessageDate: new Date().toISOString(),
    lastMessagePreview: 'hola',
    folderId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('conversationMatchesCriteria', () => {
  it('matches all when criteria empty', () => {
    expect(conversationMatchesCriteria(conv(), [])).toBe(true);
  });

  it('AND-matches channel + priority', () => {
    const criteria: FilterCriterion[] = [
      { id: '1', field: 'channel', operator: '__eq', value: 'Whatsapp' },
      { id: '2', field: 'needsHumanIntervention', operator: '__eq', value: 'true' },
    ];
    expect(
      conversationMatchesCriteria(
        conv({ channel: 'Whatsapp', needsHumanIntervention: true }),
        criteria,
      ),
    ).toBe(true);
    expect(
      conversationMatchesCriteria(
        conv({ channel: 'Web', needsHumanIntervention: true }),
        criteria,
      ),
    ).toBe(false);
  });

  it('matches Sin carpeta sentinel', () => {
    const criteria: FilterCriterion[] = [
      { id: '1', field: 'folderId', operator: '__eq', value: FOLDER_NONE_VALUE },
    ];
    expect(conversationMatchesCriteria(conv({ folderId: null }), criteria)).toBe(true);
    expect(conversationMatchesCriteria(conv({ folderId: '9' }), criteria)).toBe(false);
  });

  it('matches displayName contains', () => {
    const criteria: FilterCriterion[] = [
      { id: '1', field: 'displayName', operator: '__like', value: 'an' },
    ];
    expect(conversationMatchesCriteria(conv({ displayName: 'Ana' }), criteria)).toBe(true);
    expect(conversationMatchesCriteria(conv({ displayName: 'Bob' }), criteria)).toBe(false);
  });
});

describe('chip ↔ criteria sync', () => {
  it('criteriaFromChipChange injects priority', () => {
    const next = criteriaFromChipChange([], { kind: 'status', value: 'priority' });
    expect(next).toEqual([
      {
        id: 'chip-priority',
        field: 'needsHumanIntervention',
        operator: '__eq',
        value: 'true',
      },
    ]);
  });

  it('chipsFromCriteria derives priority chip', () => {
    const chips = chipsFromCriteria(
      [
        {
          id: '1',
          field: 'needsHumanIntervention',
          operator: '__eq',
          value: 'true',
        },
      ],
      { status: 'all', folder: 'all' },
    );
    expect(chips.status).toBe('priority');
  });
});

describe('splitListCriteria', () => {
  it('sends one channel and one folder to the list, and narrows them with a multi-channel pick', () => {
    const split = splitListCriteria([
      { id: '1', field: 'channel', operator: '__eq', value: 'Whatsapp' },
      { id: '2', field: 'folderId', operator: '__eq', value: FOLDER_NONE_VALUE },
      { id: '3', field: 'channel', operator: '__in', value: 'Whatsapp,Web' },
      { id: '4', field: 'phoneNumber', operator: '__like', value: '+54 9 341' },
    ]);
    expect(split.filter).toEqual({ channel: 'Whatsapp', folder: 'none', phone: '549341' });
    expect(split.extra).toEqual([]);
    expect(criteriaFromListFilter(split.filter).map((c) => c.field)).toEqual([
      'channel',
      'folderId',
      'phoneNumber',
    ]);
  });
});

describe('the Correo channel', () => {
  it('is one of the channels the filter offers, labelled «Correo»', () => {
    const channel = buildConversationFilterFields().find((f) => f.apiName === 'channel');
    const options = (channel?.config as { options: { value: string; label: string }[] }).options;
    expect(options).toContainEqual({ value: 'Email', label: 'Correo' });
    expect(options.map((o) => o.value)).toContain('Whatsapp');
  });

  it('goes to the list as the channel filter', () => {
    const split = splitListCriteria([{ id: '1', field: 'channel', operator: '__eq', value: 'Email' }]);
    expect(split.filter).toEqual({ channel: 'Email' });
    expect(split.extra).toEqual([]);
  });
});

/** Every row the console panel can produce (all joined with AND), and what is done with it (S13). */
describe('listAsk', () => {
  type Op = FilterCriterion['operator'];
  const row = (field: string, operator: Op, value = '', id = `${field}-${operator}-${value}`) => ({
    id,
    field,
    operator,
    value,
  });
  const ask = (rows: FilterCriterion[], base: Record<string, string> = {}, chosen = 'all') => {
    const { folder, params, local } = listAsk(chosen, rows, base);
    return { folder, params, local: local.map((c) => `${c.field} ${c.operator} ${c.value}`.trim()) };
  };
  const server = (params: Record<string, string>, folder = 'all') => ({ folder, params, local: [] });

  it.each<[FilterCriterion, ReturnType<typeof server>]>([
    [row('channel', '__eq', 'Web'), server({ channel: 'Web' })],
    [row('channel', '__in', 'Web,Email'), server({ channel: 'Web,Email' })],
    [row('channel', '__notnull'), server({})],
    [row('folderId', '__eq', 'f1'), server({}, 'f1')],
    [row('folderId', '__eq', FOLDER_NONE_VALUE), server({}, 'none')],
    [row('folderId', '__in', 'f1, f2,__none__'), server({}, 'f1,f2,none')],
    [row('folderId', '__null'), server({}, 'none')],
    [row('folderId', '__notnull'), server({}, 'any')],
    [row('isHumanInTheLoop', '__eq', 'false'), server({ is_hitl: 'false' })],
    [row('isHumanInTheLoop', '__notnull'), server({})],
    [row('needsHumanIntervention', '__eq', 'true'), server({ needs_human: 'true' })],
    [row('needsHumanIntervention', '__notnull'), server({})],
    [row('isClosed', '__eq', 'true'), server({ is_closed: 'true' })],
    [row('isClosed', '__notnull'), server({})],
    [row('displayName', '__like', 'Perez, Ana%'), server({ name: 'Perez, Ana' })],
    [row('phoneNumber', '__like', '+54 9 341'), server({ phone: '549341' })],
    // An unfinished row, or a pattern of only wildcards, filters nothing.
    [row('channel', '__eq', ''), server({})],
    [row('displayName', '__like', '%'), server({})],
  ])('asks the server: %o', (criterion, expected) => {
    expect(ask([criterion])).toEqual(expected);
  });

  it.each<FilterCriterion>([
    row('channel', '__null'),
    row('channel', '__eq', 'Fax'),
    row('isHumanInTheLoop', '__null'),
    row('needsHumanIntervention', '__null'),
    row('isClosed', '__null'),
    row('displayName', '__in', 'Ana,Bob'),
    row('displayName', '__null'),
    row('displayName', '__notnull'),
    row('phoneNumber', '__in', '1,2'),
    row('phoneNumber', '__null'),
    row('phoneNumber', '__notnull'),
  ])('keeps it on the loaded rows: %o', (criterion) => {
    expect(ask([criterion])).toEqual({
      folder: 'all',
      params: {},
      local: [`${criterion.field} ${criterion.operator} ${criterion.value}`.trim()],
    });
  });

  it('narrows the server list for an exact name or phone and keeps the exact match local', () => {
    expect(ask([row('displayName', '__eq', 'Ana')])).toEqual({
      folder: 'all',
      params: { name: 'Ana' },
      local: ['displayName __eq Ana'],
    });
    expect(ask([row('phoneNumber', '__eq', '+54 9')])).toEqual({
      folder: 'all',
      params: { phone: '+54 9' },
      local: ['phoneNumber __eq +54 9'],
    });
  });

  it('a second text condition of one field stays local', () => {
    expect(ask([row('displayName', '__like', 'an'), row('displayName', '__like', 'pe')])).toEqual({
      folder: 'all',
      params: { name: 'pe' },
      local: ['displayName __like an'],
    });
  });

  it('several conditions of one field ask what they share', () => {
    expect(ask([row('channel', '__in', 'Web,Email'), row('channel', '__eq', 'Web')])).toEqual(
      server({ channel: 'Web' }),
    );
    expect(ask([row('folderId', '__notnull'), row('folderId', '__in', 'f1,__none__')])).toEqual(
      server({}, 'f1'),
    );
    expect(ask([row('isClosed', '__eq', 'true'), row('isClosed', '__eq', 'true', 'again')])).toEqual(
      server({ is_closed: 'true' }),
    );
  });

  it('conditions that share nothing are not sent: the loaded rows are filtered', () => {
    expect(ask([row('channel', '__eq', 'Web'), row('channel', '__eq', 'Email')])).toEqual({
      folder: 'all',
      params: {},
      local: ['channel __eq Web', 'channel __eq Email'],
    });
    expect(ask([row('folderId', '__eq', 'f1'), row('folderId', '__null')], {}, 'f1')).toEqual({
      folder: 'all',
      params: {},
      local: ['folderId __eq f1', 'folderId __null'],
    });
  });

  it('never sends a second value for a parameter the view or Arconte already sends', () => {
    const open = { is_closed: 'false' };
    expect(ask([row('isClosed', '__eq', 'true')], open)).toEqual({
      folder: 'all',
      params: {},
      local: ['isClosed __eq true'],
    });
    expect(ask([row('isClosed', '__eq', 'false')], open)).toEqual(server({}));
    const canal = { scope: 'arconte', channel: 'Web' };
    expect(ask([row('channel', '__eq', 'Email')], canal)).toEqual({
      folder: 'all',
      params: {},
      local: ['channel __eq Email'],
    });
    expect(ask([row('channel', '__in', 'Web,Email')], canal)).toEqual(server({}));
  });

  it('asks the folder chosen in the rail when the panel says nothing about folders', () => {
    expect(ask([row('isClosed', '__eq', 'true')], {}, 'none')).toEqual(
      server({ is_closed: 'true' }, 'none'),
    );
  });

  it('checks the rows on screen against what the server answered, not by name or phone', () => {
    const { answered } = listAsk(
      'all',
      [row('isClosed', '__eq', 'false'), row('folderId', '__notnull'), row('phoneNumber', '__like', '+54 9 341')],
      { is_closed: 'false' },
    );
    expect(conversationMatchesCriteria(conv({ folderId: 'f1' }), answered)).toBe(true);
    expect(conversationMatchesCriteria(conv({ folderId: 'f1', isClosed: true }), answered)).toBe(false);
    expect(conversationMatchesCriteria(conv(), answered)).toBe(false);
  });
});
