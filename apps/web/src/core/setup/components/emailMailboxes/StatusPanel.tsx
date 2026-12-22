'use client';

import React, { useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import type { EmailMailboxDto, EmailMessageDto } from "@vantegrate/api-types";
import StatusBadge from "@/core/components/ui/StatusBadge";
import { useToast } from "@/core/components/ui/Toast";
import { setupBtn } from "../ui";
import {
  ARCONTE_CHANNELS_HREF,
  copyText,
  formatInstant,
  purposeLabel,
  receptionOf,
} from "./shared";

/** The address of the mailbox with its copy button. */
export function AliasRow({ address, label }: { address: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  const copy = async () => {
    if (await copyText(address)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast({ title: 'No se pudo copiar. Seleccioná la dirección y copiala a mano.', type: 'error' });
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border-strong bg-surface-alt py-1.5 pl-3 pr-1.5">
      <span className="min-w-0 flex-1 break-all text-sm font-semibold text-text-main">{address}</span>
      <button
        type="button"
        className={`${setupBtn} shrink-0`}
        aria-label={copied ? 'Dirección copiada' : label ?? 'Copiar'}
        onClick={() => void copy()}
      >
        {copied ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Copy className="size-4" aria-hidden="true" />
        )}
        {copied ? 'Copiada' : 'Copiar'}
      </button>
    </div>
  );
}

/**
 * One fact of the status. Layout follows the width of the page content (container queries, set on
 * the detail root), not the viewport: the app sidebar eats 250px, so a 1366px screen has a laptop
 * sized content area. Wide (≥1180px): a stacked column. Below: a horizontal strip. On a phone
 * (<640px) the rows marked `fold` hide until «Ver estado» is pressed.
 */
function Row({
  label,
  children,
  fold,
  open,
}: {
  label: string;
  children: React.ReactNode;
  fold?: boolean;
  open?: boolean;
}) {
  return (
    <div
      className={`min-w-0 space-y-1 @min-[1180px]:border-t @min-[1180px]:border-border-subtle @min-[1180px]:pt-3 @min-[1180px]:first:border-t-0 @min-[1180px]:first:pt-0 ${fold && !open ? "@max-[639px]:hidden" : ""}`}
    >
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd className="min-w-0 text-sm text-text-main">{children}</dd>
    </div>
  );
}

/** «Estado de la casilla»: address, destination, how mail arrives, Arconte intake and last mail. */
export function StatusPanel({
  mailbox,
  intake,
  lastMail,
  lastMailState,
}: {
  mailbox: EmailMailboxDto;
  intake: { state: 'loading' | 'error' } | { state: 'ready'; on: boolean };
  lastMail: EmailMessageDto | undefined;
  lastMailState: 'loading' | 'error' | 'ready';
}) {
  const reception = receptionOf(mailbox);
  const intakeOn = intake.state === 'ready' && intake.on;
  const intakeText =
    intake.state === 'loading'
      ? 'Comprobando…'
      : intake.state === 'error'
        ? 'Sin datos'
        : intakeOn
          ? 'Activado'
          : 'Apagado';
  const intakeAria =
    intake.state === "ready"
      ? `Ingreso a Arconte: ${intakeOn ? "activado" : "apagado"}. Cambiarlo en Arconte, Canales`
      : "Ingreso a Arconte. Cambiarlo en Arconte, Canales";
  const [open, setOpen] = useState(false);
  return (
    <section
      id="email-status"
      aria-labelledby="h-email-status"
      className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4 @min-[1180px]:space-y-4 @min-[1180px]:p-5"
    >
      <h2
        id="h-email-status"
        className="sr-only font-display text-base font-semibold text-primary @min-[1180px]:not-sr-only"
      >
        Estado de la casilla
      </h2>
      <dl className="flex flex-col gap-3 @min-[640px]:flex-row @min-[640px]:flex-wrap @min-[640px]:items-start @min-[640px]:gap-x-8 @min-[1180px]:flex-col">
        <Row label="Dirección">
          {mailbox.aliasAddress ? (
            <AliasRow address={mailbox.aliasAddress} label={`Copiar la dirección de ${mailbox.name}`} />
          ) : (
            'Todavía no hay una dirección disponible. Pedile al equipo de la plataforma que la habilite.'
          )}
        </Row>
        <Row label="Destino" fold open={open}>
          {purposeLabel(mailbox.purpose)}
        </Row>
        <Row label="Recepción" fold open={open}>
          <StatusBadge status={reception.status}>{reception.label}</StatusBadge>
        </Row>
        <Row label="Ingreso a Arconte" fold open={open}>
          <Link
            href={ARCONTE_CHANNELS_HREF}
            aria-label={intakeAria}
            className="-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge
                status={intake.state !== 'ready' ? 'neutral' : intakeOn ? 'success' : 'warning'}
              >
                {intakeText}
              </StatusBadge>
              {intake.state === 'ready' && !intakeOn ? (
                <span className="text-xs text-text-muted">
                  Los correos llegan, pero ningún adjunto entra a Arconte.
                </span>
              ) : null}
            </span>
            <ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
          </Link>
        </Row>
        <Row label="Último correo" fold open={open}>
          {lastMailState === "loading" ? (
            <span className="text-text-muted">Cargando…</span>
          ) : lastMailState === 'error' ? (
            <span className="text-text-muted">No se pudo cargar.</span>
          ) : lastMail ? (
            <>
              <p className="font-semibold">{formatInstant(lastMail.receivedAt)}</p>
              <p className="truncate text-xs text-text-muted" title={lastMail.from}>
                {lastMail.from}
              </p>
            </>
          ) : (
            <span className="text-text-muted">Todavía no llegó ningún correo.</span>
          )}
        </Row>
      </dl>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`${setupBtn} w-full @min-[640px]:hidden`}
      >
        {open ? "Ocultar estado" : "Ver estado"}
        <ChevronDown
          className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
    </section>
  );
}
