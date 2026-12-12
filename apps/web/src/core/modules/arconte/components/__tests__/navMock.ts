/**
 * In-memory App Router for Arconte page tests. `replace` updates the params and
 * re-renders whoever called `useSearchParams`, so a click that writes the URL
 * is visible on the next assertion.
 */

import { useEffect, useState } from 'react';
import { vi } from 'vitest';

export const push = vi.fn();

let params = new URLSearchParams();
const listeners = new Set<() => void>();

function publish(next: URLSearchParams) {
  params = next;
  listeners.forEach((l) => l());
}

export function resetNav() {
  publish(new URLSearchParams());
}

export function seedNav(search: string) {
  publish(new URLSearchParams(search));
}

export function useSearchParams() {
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return params;
}

export function usePathname() {
  return '/arconte';
}

export function useRouter() {
  return {
    push,
    refresh: () => {},
    replace(href: string) {
      const q = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
      publish(new URLSearchParams(q));
    },
  };
}
