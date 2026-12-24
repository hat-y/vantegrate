// @vitest-environment jsdom
// A reading that did not finish (`processingStuck`, decided by the server): it says so, offers
// «Releer» and nothing keeps polling for it. And «Releer» only where the server accepts it.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InboxPage from '../InboxPage';
import ReviewPage from '../ReviewPage';
import type { ArconteDocument } from '../../lib/contract';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import { push, resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const LIST = '/api/arconte/documents';
const DOC_PATH = `${LIST}/doc-1`;
const SAYS = 'La lectura no terminó';

const stuck = (over: Partial<ArconteDocument> = {}) =>
  makeDoc({ status: 'processing', processingStuck: true, ...over });
const settings = (c: { url: URL }) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined);

function inbox(server: { docs: ArconteDocument[] }, grants: string[] = ADMIN_GRANTS) {
  const f = installFetch(
    me(...grants),
    settings,
    (c) => {
      if (c.url.pathname !== `${DOC_PATH}/reprocess`) return undefined;
      server.docs = [makeDoc({ status: 'processing' })];
      return json(server.docs[0]);
    },
    (c) => (c.url.pathname === LIST ? json(listOf(server.docs)) : undefined),
  );
  renderWithProviders(<InboxPage />);
  return f;
}

function review(server: { doc: ArconteDocument }) {
  const f = installFetch(
    settings,
    (c) => {
      if (c.url.pathname !== `${DOC_PATH}/reprocess`) return undefined;
      server.doc = makeDoc({ status: 'processing' });
      return json(server.doc);
    },
    (c) => (c.url.pathname === DOC_PATH ? json(server.doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  return f;
}

const rereadButton = () => screen.getByRole('button', { name: 'Releer' }) as HTMLButtonElement;

beforeEach(() => {
  resetNav();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the inbox', () => {
  it('says the reading did not finish and reads it again from the row, without opening it', async () => {
    const f = inbox({ docs: [stuck()] });
    const row = await screen.findByTestId('arconte-row-ARC-000147');
    expect(within(row).getByText(SAYS)).toBeTruthy();
    const reread = await within(row).findByRole('button', { name: 'Releer' });
    await waitFor(() => expect((reread as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(reread);
    await waitFor(() => expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(1));
    await waitFor(() => expect(screen.queryByText(SAYS)).toBeNull());
    expect(push).not.toHaveBeenCalled();
  });

  it('says nothing of a document still being read', async () => {
    inbox({ docs: [makeDoc({ status: 'processing' })] });
    const row = await screen.findByTestId('arconte-row-ARC-000147');
    expect(within(row).queryByText(SAYS)).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Releer' })).toBeNull();
  });

  it('does not offer «Releer» to a person without its grant', async () => {
    inbox({ docs: [stuck()] }, ADMIN_GRANTS.filter((g) => g !== 'tool.arconte_reprocess:execute'));
    const row = await screen.findByTestId('arconte-row-ARC-000147');
    expect(within(row).getByText(SAYS)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(within(row).queryByRole('button', { name: 'Releer' })).toBeNull();
  });

  it('stops polling when every processing document is stuck', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = inbox({ docs: [stuck(), makeDoc({ id: 'b', code: 'ARC-000002' })] });
    await screen.findByTestId('arconte-row-ARC-000147');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.count('GET', LIST)).toBe(1);
  });

  it('goes on polling while one processing document is not stuck', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = inbox({ docs: [stuck(), makeDoc({ id: 'b', code: 'ARC-000002', status: 'processing' })] });
    await screen.findByTestId('arconte-row-ARC-000002');
    await vi.advanceTimersByTimeAsync(9_000);
    expect(f.count('GET', LIST)).toBeGreaterThanOrEqual(3);
  });
});

describe('the review screen', () => {
  it('says the reading did not finish and offers «Releer»', async () => {
    const f = review({ doc: stuck() });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByText(SAYS)).toBeTruthy();
    expect(screen.queryByText(/Arconte está leyendo el documento/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Aprobar' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(rereadButton().disabled).toBe(false));
    fireEvent.click(rereadButton());
    await waitFor(() => expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(1));
    await waitFor(() => expect(screen.queryByText(SAYS)).toBeNull());
  });

  it('can be deleted when stuck, not while it is being read', async () => {
    const button = () => screen.getByRole('button', { name: 'Eliminar' }) as HTMLButtonElement;
    review({ doc: stuck() });
    await waitFor(() => expect(button().disabled).toBe(false));
    cleanup();
    review({ doc: makeDoc({ status: 'processing' }) });
    await screen.findByRole('heading', { level: 1 });
    expect(button().disabled).toBe(true);
  });

  it('stops polling a stuck document', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = review({ doc: stuck() });
    await screen.findByRole('heading', { level: 1 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.count('GET', DOC_PATH)).toBe(1);
  });

  it('goes on polling a document that is not stuck', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = review({ doc: makeDoc({ status: 'processing' }) });
    await screen.findByRole('heading', { level: 1 });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(f.count('GET', DOC_PATH)).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ['review', false],
    ['validated', false],
    ['error', false],
    ['approved', true],
    ['processing', true],
  ] as const)('enables «Releer» in %s only if the server takes it (disabled: %s)', async (status, disabled) => {
    review({ doc: makeDoc({ status }) });
    await screen.findByRole('heading', { level: 1 });
    expect(rereadButton().disabled).toBe(disabled);
  });
});
