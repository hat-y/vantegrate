import { useSyncExternalStore } from 'react';

export interface ClientBrand {
  /** First label of the host (`bravik` in `bravik.vantegrate.com`), the same slug the backend uses. */
  slug: string;
  /** Readable name derived from the slug: `Bravik`, `Acme Corp`. */
  name: string;
  host: string;
}

/**
 * The client of a public auth page is the tenant the Host already names (the backend resolves the
 * tenant only from it). A bare host (`localhost`, an IP) names no client: `null`.
 */
export function clientBrandFromHost(host: string): ClientBrand | null {
  const hostname = host.split(':')[0].toLowerCase();
  const labels = hostname.split('.');
  if (labels.length < 2 || /^\d+$/.test(labels[labels.length - 1])) return null;
  const slug = labels[0];
  if (!slug || slug === 'www') return null;
  const name = slug
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return { slug, name, host };
}

const subscribeNever = () => () => {};

/** The client of the page being viewed; `null` while rendering on the server or on a bare host. */
export function useClientBrand(): ClientBrand | null {
  const host = useSyncExternalStore(
    subscribeNever,
    () => window.location.host,
    () => '',
  );
  return host ? clientBrandFromHost(host) : null;
}
