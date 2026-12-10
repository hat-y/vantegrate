import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/core/modules/chat/lib/chatClient';
import {
  conversationMatchesCriteria,
  chipsFromCriteria,
  criteriaFromChipChange,
} from '@/core/modules/chat/lib/conversationFilterMatch';
import { FOLDER_NONE_VALUE } from '@/core/modules/chat/lib/conversationFilterCatalog';
import type { FilterCriterion } from '@/custom/lib/filterOperators';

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
