// @vitest-environment jsdom
import React, { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useUnsavedChangesGuard } from '../components/ui/useUnsavedChangesGuard';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));
afterEach(cleanup);

const warns = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** Leaves in the same commit that shows the change, before any passive effect runs (AGENTS.md lesson 13). */
function Page({ dirty, seen }: { dirty: boolean; seen: boolean[] }) {
  useUnsavedChangesGuard(dirty);
  useLayoutEffect(() => {
    seen.push(warns());
  }, [dirty, seen]);
  return null;
}

it('warns from the moment there is something to lose, and stops when there is not', () => {
  const seen: boolean[] = [];
  const page = render(<Page dirty={false} seen={seen} />);
  page.rerender(<Page dirty seen={seen} />);
  page.rerender(<Page dirty={false} seen={seen} />);
  expect(seen).toEqual([false, true, false]);
});
