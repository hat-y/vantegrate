/** The states of a list with how many records each holds, as buttons (sellium-excel S8). */

import Link from 'next/link';

export interface ListStateLink {
  id: string;
  label: string;
  href: string;
  /** `null`: not known, never a zero. */
  count: number | null;
  current: boolean;
}

export default function ListStates({ states }: { states: ListStateLink[] }) {
  return (
    <nav aria-label="Estados" className="border-b border-border-subtle px-4 py-2">
      <ul className="flex flex-wrap gap-1">
        {states.map((state) => (
          <li key={state.id}>
            <Link
              href={state.href}
              scroll={false}
              aria-current={state.current ? 'true' : undefined}
              className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-3 text-sm font-semibold text-text-muted hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 aria-[current=true]:border-primary/30 aria-[current=true]:bg-primary-soft aria-[current=true]:text-primary sm:min-h-9"
            >
              {state.label}{' '}
              <span className="text-xs font-bold tabular-nums">
                {state.count === null ? '—' : state.count.toLocaleString('es-AR')}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
