'use client';

/* eslint-disable @next/next/no-img-element -- the tenant logo is served by the BFF, already sized */
import React from 'react';
import { AppIcon } from '@/core/components/AppIcon';
import '@/core/components/icons';
import { useClientBrand } from '@/core/auth/clientBrand';
import { VantiosLogo } from '@/core/modules/vantios/VantiosLogo';

/** Two-tone icons of the areas: navy strokes (`currentColor`) with one gold part. */
const AREAS: Record<string, React.ReactNode> = {
  personas: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M3 20a6 6 0 0 1 12 0" />
      <g className="text-vantios-arc">
        <circle cx="17" cy="9" r="2.5" />
        <path d="M17 14.5a5 5 0 0 1 4.5 5" />
      </g>
    </>
  ),
  empresa: (
    <>
      <path d="M4 21V4h10v17M14 10h6v11M2.5 21h19M8 8h2M8 12h2" />
      <path className="text-vantios-arc" d="M8 16h2M17 14h.01M17 17h.01" />
    </>
  ),
  integraciones: (
    <>
      <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-6 6" />
      <path className="text-vantios-arc" d="M12 17a6 6 0 0 1-6-6M12 17v4" />
    </>
  ),
  aplicaciones: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <rect className="text-vantios-arc" x="14" y="3" width="7" height="7" rx="1.5" />
    </>
  ),
  laboratorio: (
    <>
      <path d="M9 3h6M10 3v6l-5.5 9.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" />
      <path className="text-vantios-arc" d="M7.5 15h9" />
    </>
  ),
  resumen: (
    <>
      <path d="M5 20v-7h3v7zM16 20V4h3v16z" />
      <path className="text-vantios-arc" d="M10.5 20V9h3v11z" />
    </>
  ),
};

export function AreaIcon({ area, className = 'size-5' }: { area: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 text-primary ${className}`}
    >
      {AREAS[area] ?? AREAS.aplicaciones}
    </svg>
  );
}

export type SetupAppId = 'sellium' | 'arconte' | 'vantios';

export function AppMark({ app, size = 22 }: { app: SetupAppId; size?: number }) {
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center">
      {app === 'vantios' ? (
        <VantiosLogo size={size} />
      ) : (
        <AppIcon name={app === 'sellium' ? 'chat_bubble' : 'arconte'} size={size} />
      )}
    </span>
  );
}

/** The logo of the company, or the initial of its name. */
export function CompanyMark({
  logoUrl,
  name,
  className,
}: {
  logoUrl: string | null;
  name: string;
  className: string;
}) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center overflow-hidden font-bold ${className}`}>
      {logoUrl ? (
        <img src={logoUrl} alt="" className="size-full object-contain" />
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

export function ClientMark() {
  const brand = useClientBrand();
  return (
    <CompanyMark
      logoUrl={brand?.logoUrl ?? null}
      name={brand?.name ?? ''}
      className={`size-5 rounded-md text-xs ${brand?.logoUrl ? 'bg-surface' : 'bg-primary text-surface'}`}
    />
  );
}
