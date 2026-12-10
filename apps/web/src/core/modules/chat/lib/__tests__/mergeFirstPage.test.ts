import { describe, expect, it, vi } from 'vitest';
import type { InfiniteData } from '@tanstack/react-query';
import type { ChatConversationPageDto } from '@vantegrate/api-types';
import { conversationDto } from '@/core/modules/chat/components/__tests__/chatApiFixtures';

vi.mock('@/core/modules/chat/lib/chatApi', () => ({}));

const { mergeFirstPage } = await import('../chatConsoleQueries');

type Pages = InfiniteData<ChatConversationPageDto, string | undefined>;
const page = (ids: string[], nextCursor?: string): ChatConversationPageDto => ({
  conversations: ids.map((id) => conversationDto(id)),
  nextCursor,
});
const loaded = (pages: ChatConversationPageDto[]): Pages => ({
  pages,
  pageParams: pages.map((_, i) => (i === 0 ? undefined : `cur${i}`)),
});

describe('mergeFirstPage', () => {
  it('keeps pages[0].nextCursor when more pages are loaded', () => {
    const merged = mergeFirstPage(loaded([page(['c1', 'c2'], 'cur1'), page(['c3'], 'cur2')]), page(['c9', 'c1'], 'curX'))!;
    expect(merged.pages.map((p) => p.nextCursor)).toEqual(['cur1', 'cur2']);
    expect(merged.pages[0].conversations.map((c) => c.id)).toEqual(['c9', 'c1', 'c2']);
  });

  it('takes the fresh nextCursor when only the first page is loaded', () => {
    const merged = mergeFirstPage(loaded([page(['c1'], 'cur1')]), page(['c1'], 'curX'))!;
    expect(merged.pages[0].nextCursor).toBe('curX');
  });

  it('drops from deeper pages a row that moved up to the first page', () => {
    const merged = mergeFirstPage(loaded([page(['c1'], 'cur1'), page(['c3', 'c4'])]), page(['c3', 'c1'], 'curX'))!;
    expect(merged.pages[1].conversations.map((c) => c.id)).toEqual(['c4']);
  });
});
