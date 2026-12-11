import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatViewCountsDto } from '@vantegrate/api-types';
import { listConversations, getViewCounts, listFolders } from '../chatApi';
import { availableViews, hasOpenThread, viewCount } from '../../components/chatConsoleModel';

const COUNTS: ChatViewCountsDto = {
  mine: 2,
  unassigned: 3,
  assigned: 6,
  needsHuman: 1,
  withAgent: 4,
  unread: 1,
  open: 5,
  arconte: { all: 9, review: 2, error: 1, approved: 3, mine: 1, exported: 4 },
};

const fetchMock = vi.fn(async (..._args: unknown[]) => ({
  ok: true,
  status: 200,
  json: async () => ({ conversations: [], folders: [] }),
}));
const lastUrl = () => new URL(String(fetchMock.mock.calls.at(-1)![0]), 'http://localhost');

afterEach(() => {
  fetchMock.mockClear();
  vi.unstubAllGlobals();
});

describe('Arconte mode of the console model', () => {
  it('has the six Arconte views, and the counts come from the arconte block', () => {
    expect(availableViews(undefined, 'arconte').map((item) => item.label)).toEqual([
      'Todas con documentos',
      'Para revisar',
      'Con error',
      'Listas para exportar',
      'Mías',
      'Exportadas',
    ]);
    expect(availableViews().some((item) => item.label === 'Para revisar')).toBe(false);
    expect(viewCount('all', COUNTS, 'arconte')).toBe(9);
    expect(viewCount('review', COUNTS, 'arconte')).toBe(2);
    expect(viewCount('mine', COUNTS, 'arconte')).toBe(1);
    // Sellium keeps its own numbers, and an Arconte view has none there.
    expect(viewCount('all', COUNTS)).toBe(5);
    expect(viewCount('mine', COUNTS)).toBe(2);
    expect(viewCount('review', COUNTS)).toBeNull();
    // Without the arconte block (an old answer) there is no number, not a wrong one.
    expect(viewCount('all', { ...COUNTS, arconte: undefined }, 'arconte')).toBeNull();
  });

  it('opens a thread under either base path', () => {
    expect(hasOpenThread('/sellium/chat-console/c1')).toBe(true);
    expect(hasOpenThread('/arconte/consola/c1')).toBe(true);
    expect(hasOpenThread('/arconte/consola')).toBe(false);
    expect(hasOpenThread('/arconte/mesa-de-entrada/c1')).toBe(false);
  });
});

describe('the chat API client in Arconte mode', () => {
  it('lists with scope=arconte, the view and the filters; Sellium mode asks as before', async () => {
    vi.stubGlobal('fetch', fetchMock);
    await listConversations({
      view: 'approved',
      mode: 'arconte',
      filters: { canal: 'Web', estado: 'error', proveedor: ' Pampa ' },
    });
    expect(Object.fromEntries(lastUrl().searchParams)).toEqual({
      limit: '100',
      scope: 'arconte',
      view: 'approved',
      channel: 'Web',
      estado: 'error',
      proveedor: 'Pampa',
    });
    await listConversations({ view: 'mine', mode: 'arconte', search: 'ARC-1' });
    // A search looks in the whole scope: no view.
    expect(Object.fromEntries(lastUrl().searchParams)).toEqual({ limit: '100', scope: 'arconte', search: 'ARC-1' });
    await listConversations({ view: 'needs' });
    expect(Object.fromEntries(lastUrl().searchParams)).toEqual({ limit: '100', needs_human: 'true', is_closed: 'false' });
  });

  it('asks the counts and the folders for the scope only in Arconte mode', async () => {
    vi.stubGlobal('fetch', fetchMock);
    await getViewCounts('arconte');
    expect(lastUrl().pathname + lastUrl().search).toBe('/api/chat/views/counts?scope=arconte');
    await getViewCounts();
    expect(lastUrl().pathname + lastUrl().search).toBe('/api/chat/views/counts');
    await listFolders('arconte');
    expect(lastUrl().pathname + lastUrl().search).toBe('/api/chat/folders?scope=arconte');
    await listFolders();
    expect(lastUrl().pathname + lastUrl().search).toBe('/api/chat/folders');
  });
});
