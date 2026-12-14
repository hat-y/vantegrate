'use client';

import React from 'react';
import Image from 'next/image';
import { useClientBrand } from '../clientBrand';
import { AuthIllustration } from './AuthIllustration';

/**
 * Split layout of the login and the password-link pages (user-onboarding S8, design
 * `design/auth-pages/02-panel-dividido.html`): brand panel on the left, the form on the right.
 * Up to 820 px the panel collapses into a compact header.
 */
export function PasswordLinkCard({
  title,
  lead,
  children,
}: {
  title: string;
  lead?: React.ReactNode;
  children: React.ReactNode;
}) {
  const brand = useClientBrand();
  const client = brand?.name ?? null;
  return (
    <div className="min-h-dvh bg-background text-text-main min-[821px]:grid min-[821px]:grid-cols-[5fr_6fr]">
      <aside
        aria-label="Vantegrate"
        className="relative hidden h-dvh flex-col overflow-hidden bg-linear-to-br from-primary to-deep-navy p-12 text-surface min-[821px]:sticky min-[821px]:top-0 min-[821px]:flex max-[1100px]:p-8"
      >
        <div className="flex items-center gap-3">
          <Image src="/icon.svg" alt="" width={44} height={44} unoptimized className="size-11 flex-none" />
          <span className="text-xl font-bold leading-tight tracking-tight">Vantegrate</span>
          {client ? (
            <span className="ml-auto rounded-full border border-surface/35 px-3 py-1 text-xs font-semibold tracking-wide">
              {client}
            </span>
          ) : null}
        </div>
        <AuthIllustration className="pointer-events-none absolute -right-16 top-24 w-[520px] max-w-none opacity-95 max-[1100px]:-right-24 max-[1100px]:w-[440px]" />
        <div className="relative z-10 mt-auto max-w-[420px]">
          <h2 className="mb-4 text-4xl font-bold leading-tight tracking-tight max-[1100px]:text-3xl">
            Las conversaciones, las facturas y tu equipo, en un solo lugar.
          </h2>
          <p className="text-base text-primary-soft">
            {client
              ? `Entrá con tu correo de ${client} para seguir donde lo dejaste.`
              : 'Entrá con tu correo para seguir donde lo dejaste.'}
          </p>
        </div>
        {brand ? (
          <p className="relative z-10 mt-8 text-sm text-primary-soft">
            Acceso para el equipo de {brand.name} · {brand.host}
          </p>
        ) : null}
      </aside>

      <div className="flex min-w-0 flex-col">
        <div className="flex items-center gap-3 bg-linear-to-br from-primary to-deep-navy px-4 py-3 text-surface min-[821px]:hidden">
          <Image src="/icon.svg" alt="" width={36} height={36} unoptimized className="size-9 flex-none" />
          <span className="text-base font-bold leading-tight tracking-tight">Vantegrate</span>
          {client ? (
            <span className="ml-auto rounded-full border border-surface/35 px-3 py-1 text-xs font-semibold tracking-wide">
              {client}
            </span>
          ) : null}
        </div>
        <main className="flex flex-1 items-start justify-center px-4 pb-10 pt-6 min-[821px]:items-center min-[821px]:px-6 min-[821px]:py-12">
          <div className="w-full max-w-100">
            <h1 className="mb-2 text-2xl font-bold leading-tight tracking-tight min-[821px]:text-[28px]">
              {title}
            </h1>
            {lead ? <p className="mb-6 text-[15px] text-text-muted">{lead}</p> : <div className="mb-6" />}
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

export const FIELD_INPUT_CLASS =
  'h-11 w-full rounded-lg border border-border-strong bg-surface-alt px-3.5 text-base text-text-main placeholder:text-text-placeholder transition-colors focus:border-primary focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[invalid=true]:border-status-danger';
export const FIELD_LABEL_CLASS = 'mb-1 block text-sm font-semibold text-text-main';
export const SUBMIT_CLASS =
  'inline-flex h-11 w-full items-center justify-center rounded-lg border border-primary bg-primary text-[15px] font-semibold text-surface transition-colors hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
export const LINK_CLASS =
  'inline-flex min-h-11 items-center rounded text-sm font-semibold text-primary underline underline-offset-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';

const ALERT_TONES = {
  danger: 'border-status-danger/25 bg-status-danger-soft text-status-danger',
  warning: 'border-status-warning/25 bg-status-warning-soft text-status-warning',
  success: 'border-status-success/25 bg-status-success-soft text-status-success',
} as const;

/** Banner with a live-region role: `alert` for failures, `status` for good news. */
export function Banner({
  tone,
  title,
  children,
  role,
}: {
  tone: keyof typeof ALERT_TONES;
  title?: string;
  children?: React.ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <div
      role={role ?? (tone === 'success' ? 'status' : 'alert')}
      className={`mb-5 rounded-lg border px-3.5 py-3 text-sm leading-snug ${ALERT_TONES[tone]}`}
    >
      {title ? <strong className="block font-semibold">{title}</strong> : null}
      {children}
    </div>
  );
}

export function AlertBox({ children }: { children: React.ReactNode }) {
  return <Banner tone="danger">{children}</Banner>;
}
