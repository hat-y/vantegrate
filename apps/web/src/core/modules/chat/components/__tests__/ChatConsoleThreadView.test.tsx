// @vitest-environment node

/**
 * The thread loads its conversation with the single GET
 * (`/api/chat/conversations/{id}`), not by searching the first page of the
 * list. Only the backend is faked (a local HTTP stub with typeshare-shaped
 * payloads).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubRequest, type StubReply } from '@/core/lib/backend/__tests__/stubServer';
import { conversationDto } from './chatApiFixtures';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (n: string) => (n === 'vantegrate_session' ? { value: 'tok' } : undefined) }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/core/modules/chat/components/ChatConversationBody', () => ({ default: () => null }));

const { default: ChatConsoleThreadView } = await import('../ChatConsoleThreadView');

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let answer: (req: StubRequest) => StubReply;

const ID = '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a01';

beforeEach(async () => {
  answer = (req) => {
    if (req.url.startsWith(`/api/chat/conversations/${ID}/messages`)) {
      return { body: JSON.stringify({ messages: [], nextCursor: null }) };
    }
    if (req.url === `/api/chat/conversations/${ID}`) {
      return {
        body: JSON.stringify(
          conversationDto(ID, { displayName: 'Carolina Benítez', isUnread: true, assignedUserId: 'u1', assignedUserName: 'Ana Molina', needsHumanIntervention: true }),
        ),
      };
    }
    return { status: 404, body: '{}' };
  };
  stub = await startStubBackend((req) => answer(req));
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

type Rendered = { props: Record<string, unknown> };

describe('ChatConsoleThreadView', () => {
  it('loads the conversation by id with the single GET and never lists the first page', async () => {
    const el = (await ChatConsoleThreadView({ conversationId: ID })) as unknown as Rendered;
    const urls = stub.requests.map((r) => r.url);
    expect(urls).toContain(`/api/chat/conversations/${ID}`);
    expect(urls.some((u) => /^\/api\/chat\/conversations(\?|$)/.test(u))).toBe(false);
    expect(el.props).toMatchObject({
      conversationId: ID,
      contactTitle: 'Carolina Benítez',
      assignedUserId: 'u1',
      assignedUserName: 'Ana Molina',
      isUnread: true,
      needsHumanIntervention: true,
    });
    const single = stub.requests.find((r) => r.url === `/api/chat/conversations/${ID}`)!;
    expect(single.headers.cookie).toBe('vantegrate_session=tok');
  });

  it('opens on the newest page (order=desc) and hands nextCursor to the body', async () => {
    const base = answer;
    answer = (req) =>
      req.url.startsWith(`/api/chat/conversations/${ID}/messages`)
        ? { body: JSON.stringify({ messages: [], nextCursor: 'v1.older' }) }
        : base(req);
    const el = (await ChatConsoleThreadView({ conversationId: ID })) as unknown as Rendered;
    const msgs = stub.requests.find((r) => r.url.startsWith(`/api/chat/conversations/${ID}/messages`))!;
    expect(new URL(msgs.url, 'http://x').searchParams.get('order')).toBe('desc');
    expect(el.props.initialNextCursor).toBe('v1.older');
  });

  it('a conversation beyond the first 50 of the list opens (no list search)', async () => {
    // The stub has no list route at all: only the single GET can find it.
    const el = (await ChatConsoleThreadView({ conversationId: ID })) as unknown as Rendered;
    expect(el.props.conversationId).toBe(ID);
  });

  it('answers not found when the backend says 404', async () => {
    answer = (req) =>
      req.url.includes('/messages')
        ? { body: JSON.stringify({ messages: [], nextCursor: null }) }
        : { status: 404, body: JSON.stringify({ title: 'Not Found', status: 404, code: 'CONVERSATION_NOT_FOUND' }) };
    await expect(ChatConsoleThreadView({ conversationId: ID })).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('shows the error card when the backend fails', async () => {
    answer = (req) =>
      req.url.includes('/messages') ? { body: JSON.stringify({ messages: [], nextCursor: null }) } : { status: 500, body: '{}' };
    const el = (await ChatConsoleThreadView({ conversationId: ID })) as unknown as { type: string };
    expect(el.type).toBe('section');
  });
});
