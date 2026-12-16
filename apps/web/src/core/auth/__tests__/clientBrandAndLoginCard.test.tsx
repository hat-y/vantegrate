// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  clientBrandFromHost,
  invalidateClientBrandCache,
  useClientBrand,
} from '../clientBrand';
import { PasswordLinkCard } from '../passwordLink/PasswordLinkCard';

vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
}));

function setHost(host: string) {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, host },
    configurable: true,
    writable: true,
  });
}

function BrandProbe() {
  const brand = useClientBrand();
  return (
    <PasswordLinkCard title={brand ? `Iniciá sesión en ${brand.name}` : 'Iniciá sesión'}>
      <p>Formulario</p>
    </PasswordLinkCard>
  );
}

afterEach(() => {
  cleanup();
  invalidateClientBrandCache();
  vi.unstubAllGlobals();
  setHost('localhost:3000');
});

describe('clientBrand + PasswordLinkCard', () => {
  it('derives slug and fallback name from tenant subdomains and ignores bare hosts', () => {
    expect(clientBrandFromHost('localhost:3000')).toBeNull();
    expect(clientBrandFromHost('127.0.0.1:3000')).toBeNull();
    expect(clientBrandFromHost('www.vantegrate.com')).toBeNull();
    expect(clientBrandFromHost('bravik.vantegrate.com')).toMatchObject({
      slug: 'bravik',
      name: 'Bravik',
      host: 'bravik.vantegrate.com',
      hasLogo: false,
      logoUrl: null,
    });
  });

  it('hydrates display name and client logo above the heading while keeping the left panel Vantegrate', async () => {
    setHost('bravik.vantegrate.com');
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          name: 'Bravik S.A.',
          slug: 'bravik',
          hasLogo: true,
          logoVersion: 'abcdef0123456789',
          logoWidth: 320,
          logoHeight: 80,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<BrandProbe />);

    // Host fallback renders immediately before the fetch resolves.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciá sesión en Bravik');

    // Hydrated display name and client logo appear above the heading.
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'Iniciá sesión en Bravik S.A.',
      );
    });
    const clientLogo = screen.getByAltText('Bravik S.A.') as HTMLImageElement;
    expect(clientLogo.getAttribute('src')).toBe('/api/auth/brand/logo?v=abcdef0123456789');

    // Left panel uses the white Vantegrate wordmark without mixing client host metadata.
    const wordmarks = screen.getAllByAltText('Vantegrate');
    expect(wordmarks.length).toBeGreaterThanOrEqual(1);
    expect(wordmarks[0].getAttribute('src')).toBe('/logo-vantegrate-white.png');
    expect(screen.queryByText('bravik.vantegrate.com')).toBeNull();
  });

  it('does not render a client logo image when the tenant has no logo uploaded', async () => {
    setHost('acme.vantegrate.com');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            name: 'Acme',
            slug: 'acme',
            hasLogo: false,
            logoVersion: null,
          }),
          { status: 200 },
        ),
      ),
    );

    render(<BrandProbe />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciá sesión en Acme');
    });
    expect(screen.queryByAltText('Acme')).toBeNull();
  });
});
