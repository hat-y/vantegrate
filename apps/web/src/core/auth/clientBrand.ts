import { useEffect, useState, useSyncExternalStore } from 'react';
import type { PublicBrandDto } from '@vantegrate/api-types';

export interface ClientBrand {
  /** First label of the host (`bravik` in `bravik.vantegrate.com`), the same slug the backend uses. */
  slug: string;
  /** Configured display name (or readable fallback derived from the slug until loaded). */
  name: string;
  host: string;
  hasLogo: boolean;
  /** Versioned public logo URL (`/api/auth/brand/logo?v=<hash>`) when the tenant has a logo. */
  logoUrl: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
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
  return {
    slug,
    name,
    host,
    hasLogo: false,
    logoUrl: null,
    logoWidth: null,
    logoHeight: null,
  };
}

export function buildBrandLogoUrl(version: string | null | undefined): string | null {
  if (!version) return null;
  return `/api/auth/brand/logo?v=${encodeURIComponent(version)}`;
}

const brandCache = new Map<string, PublicBrandDto | null>();
const inflight = new Map<string, Promise<PublicBrandDto | null>>();

export function invalidateClientBrandCache(): void {
  brandCache.clear();
  inflight.clear();
}

async function loadPublicBrand(host: string): Promise<PublicBrandDto | null> {
  if (brandCache.has(host)) return brandCache.get(host) ?? null;
  const existing = inflight.get(host);
  if (existing) return existing;

  const request = (async () => {
    try {
      const res = await fetch('/api/auth/brand', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        brandCache.set(host, null);
        return null;
      }
      const dto = (await res.json()) as PublicBrandDto;
      if (!dto || typeof dto.name !== 'string') {
        brandCache.set(host, null);
        return null;
      }
      brandCache.set(host, dto);
      return dto;
    } catch {
      return null;
    } finally {
      inflight.delete(host);
    }
  })();

  inflight.set(host, request);
  return request;
}

const subscribeNever = () => () => {};

/**
 * The client of the page being viewed; `null` while rendering on the server or on a bare host.
 * Returns the host-derived name synchronously on first paint (zero CLS), then hydrates the
 * configured display name and logo from `/api/auth/brand` for tenant subdomains.
 */
export function useClientBrand(): ClientBrand | null {
  const host = useSyncExternalStore(
    subscribeNever,
    () => window.location.host,
    () => '',
  );
  const fallback = host ? clientBrandFromHost(host) : null;
  const fallbackHost = fallback?.host ?? null;
  const [remote, setRemote] = useState<{ host: string; dto: PublicBrandDto | null }>(() => ({
    host,
    dto: host && brandCache.has(host) ? (brandCache.get(host) ?? null) : null,
  }));

  useEffect(() => {
    if (!fallbackHost) return;
    let active = true;
    void loadPublicBrand(fallbackHost).then((dto) => {
      if (active) setRemote({ host: fallbackHost, dto });
    });
    return () => {
      active = false;
    };
  }, [fallbackHost]);

  if (!fallback) return null;
  const dto = remote.host === fallback.host ? remote.dto : (brandCache.get(fallback.host) ?? null);
  if (!dto) return fallback;

  return {
    slug: dto.slug || fallback.slug,
    name: dto.name.trim() || fallback.name,
    host: fallback.host,
    hasLogo: Boolean(dto.hasLogo && dto.logoVersion),
    logoUrl: dto.hasLogo ? buildBrandLogoUrl(dto.logoVersion) : null,
    logoWidth: dto.logoWidth ?? null,
    logoHeight: dto.logoHeight ?? null,
  };
}
