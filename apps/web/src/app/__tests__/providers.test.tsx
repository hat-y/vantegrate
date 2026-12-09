// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Providers } from '../providers';

afterEach(cleanup);

function Loader({ load }: { load: () => Promise<string> }) {
  const query = useQuery({ queryKey: ['providers-test'], queryFn: load });
  if (query.isError) return <p>failed</p>;
  return <p>{query.data ?? 'loading'}</p>;
}

function Toggle({ load }: { load: () => Promise<string> }) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button onClick={() => setShown((s) => !s)}>toggle</button>
      {shown ? <Loader load={load} /> : null}
    </>
  );
}

describe('Providers query client', () => {
  it('keeps one client across re-renders', () => {
    const seen: QueryClient[] = [];
    function Probe() {
      seen.push(useQueryClient());
      return null;
    }
    const { rerender } = render(<Providers><Probe /></Providers>);
    rerender(<Providers><Probe /></Providers>);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
  });

  it('shows a failed load without retrying it', async () => {
    const load = vi.fn().mockRejectedValue(new Error('boom'));
    render(<Providers><Loader load={load} /></Providers>);
    expect(await screen.findByText('failed')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads again when the component mounts again', async () => {
    const load = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    render(<Providers><Toggle load={load} /></Providers>);
    expect(await screen.findByText('first')).toBeTruthy();
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(screen.queryByText('first')).toBeNull());
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('second')).toBeTruthy();
  });
});
