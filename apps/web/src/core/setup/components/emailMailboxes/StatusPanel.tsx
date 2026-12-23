'use client';

import React, { useState } from 'react';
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
