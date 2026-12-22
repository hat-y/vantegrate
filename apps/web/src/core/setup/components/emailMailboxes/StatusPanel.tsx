'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { SetupPanel, setupPanelBtnMain } from '../ui';
import { copyText } from './shared';

/** Copies an address, telling the person when the browser refuses. */
export function useCopyAddress() {
  const { toast } = useToast();
  return async (address: string) => {
    const done = await copyText(address);
    toast(
      done
        ? { title: 'Dirección copiada.', type: 'success' }
        : { title: 'No se pudo copiar. Seleccioná la dirección y copiala a mano.', type: 'error' },
    );
    return done;
  };
}

/** An address that wraps after the «@», so a narrow screen does not cut a word of it. */
export function Address({ value }: { value: string }) {
  // May break only after «@» and after the dots.
  const parts = value.match(/[^@.]+[@.]?/g) ?? [value];
  return (
    <span className="[overflow-wrap:anywhere]">
      {parts.map((part, index) => (
        <React.Fragment key={index}>
          {part}
          <wbr />
        </React.Fragment>
      ))}
    </span>
  );
}

/** The navy panel of a mailbox: the address Vantegrate gives, which is the one to forward to. */
export function AddressPanel({ mailbox }: { mailbox: EmailMailboxDto }) {
  const copy = useCopyAddress();
  const [copied, setCopied] = useState(false);
  const address = mailbox.aliasAddress;
  return (
    <div className="[overflow-wrap:anywhere]">
      <SetupPanel
        id="email-address"
        eyebrow={address ? 'Reenviá tus correos a esta dirección' : undefined}
        title={address ? <Address value={address} /> : 'Todavía no hay una dirección disponible'}
        subtitle={address ? undefined : 'Pedile al equipo de la plataforma que la habilite.'}
        action={
          address ? (
            <button
              type="button"
              className={`${setupPanelBtnMain} max-sm:w-full`}
              aria-label={copied ? 'Dirección copiada' : `Copiar la dirección de ${mailbox.name}`}
              onClick={() =>
                void copy(address).then((done) => {
                  if (!done) return;
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                })
              }
            >
              {copied ? 'Dirección copiada' : 'Copiar dirección'}
            </button>
          ) : undefined
        }
      />
    </div>
  );
}

/** A titled box of rows. */
export function Group({
  id,
  title,
  hint,
  children,
}: {
  id: string;
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`h-${id}`} className="space-y-3">
      <div>
        <h2 id={`h-${id}`} className="font-display text-base font-semibold text-primary">
          {title}
        </h2>
        <p className="mt-1 text-sm text-text-muted">{hint}</p>
      </div>
      <div
        data-setup-box=""
        className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface px-4 sm:px-5"
      >
        {children}
      </div>
    </section>
  );
}

const ROW = 'flex min-h-[52px] w-full flex-wrap items-center justify-between gap-x-3 py-2 text-left text-sm';
const ACTIONABLE =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary hover:text-primary';

/** A setting: its name, its value and, when it opens something, a chevron. */
export function ValueRow({
  label,
  children,
  href,
  ariaLabel,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  href?: string;
  ariaLabel?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="shrink-0 text-text-main">{label}</span>
      <span className="ml-auto flex min-w-0 items-center justify-end gap-2 text-right text-text-muted [overflow-wrap:anywhere]">
        {children}
        {href || onClick ? <ChevronRight className="size-4 shrink-0" aria-hidden="true" /> : null}
      </span>
    </>
  );
  if (href) {
    return (
      <Link href={href} aria-label={ariaLabel} className={`${ROW} ${ACTIONABLE}`}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={`${ROW} ${ACTIONABLE}`}>
        {body}
      </button>
    );
  }
  return <div className={ROW}>{body}</div>;
}
