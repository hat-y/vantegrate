// @vitest-environment jsdom
//
// The person can act on a file in the same commit that shows it as uploaded, before React runs
// passive effects. The probe acts from a layout effect, which is exactly that moment.

import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useAttachments } from '../useAttachments';

type Attachments = ReturnType<typeof useAttachments>;

const CONFIG = { enabled: true, maxMb: 1, maxFiles: 3, accept: ['image/png'] };
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push(`${init.method ?? 'GET'} ${String(input)}`);
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      return new Response(
        JSON.stringify({ id: 'a1', name: 'foto.png', kind: 'image', contentType: 'image/png', sizeBytes: 1 }),
        { status: 201 },
      );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function uploadThen(onReady: (attachments: Attachments) => void) {
  const ensureThread = async () => 't1';
  let current: Attachments | undefined;
  let acted = false;
  function Probe() {
    const attachments = useAttachments(CONFIG, 't1', ensureThread);
    useLayoutEffect(() => {
      current = attachments;
      if (acted || attachments.files[0]?.status !== 'ready') return;
      acted = true;
      onReady(attachments);
    });
    return <output>{attachments.files.length}</output>;
  }
  render(<Probe />);
  act(() => current?.add([new File(['x'], 'foto.png', { type: 'image/png' })]));
  await waitFor(() => expect(acted).toBe(true));
}

it('removing a file the moment it is uploaded deletes it from the server', async () => {
  await uploadThen((attachments) => attachments.remove(attachments.files[0].uid));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('0'));
  expect(calls).toEqual(['POST /api/ai/threads/t1/attachments', 'DELETE /api/ai/attachments/a1']);
});

it('sending the moment a file is uploaded takes the file with the message', async () => {
  let taken: ReturnType<Attachments['take']> = [];
  await uploadThen((attachments) => {
    taken = attachments.take();
  });
  expect(taken).toEqual([{ id: 'a1', name: 'foto.png', sizeBytes: 1 }]);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('0'));
  expect(calls).toEqual(['POST /api/ai/threads/t1/attachments']);
});
