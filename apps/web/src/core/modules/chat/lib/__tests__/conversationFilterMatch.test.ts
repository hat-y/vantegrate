import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import {
  conversationMatchesCriteria,
  chipsFromCriteria,
  criteriaFromChipChange,
  criteriaFromListFilter,
  splitListCriteria,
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
  it('sends one channel and one folder to the list and keeps a multi-channel pick local', () => {
    const split = splitListCriteria([
      { id: '1', field: 'channel', operator: '__eq', value: 'Whatsapp' },
      { id: '2', field: 'folderId', operator: '__eq', value: FOLDER_NONE_VALUE },
      { id: '3', field: 'channel', operator: '__in', value: 'Whatsapp,Web' },
      { id: '4', field: 'phoneNumber', operator: '__like', value: '+54 9 341' },
    ]);
    expect(split.filter).toEqual({ channel: 'Whatsapp', folder: 'none', phone: '549341' });
    expect(split.extra.map((c) => c.id)).toEqual(['3']);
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
