'use client';

import React from 'react';
import { AlertTriangle, Check, Minus, X } from 'lucide-react';
import type { ChannelManualDto, ChannelOperationDto, ChannelStepDto, ChannelStepReason } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { SetupRow, SetupRows, setupBtn } from '@/core/setup/components/ui';
import { channelErrorMessage, type ChannelOperation } from '@/core/setup/channels/client';
import { channelState, isWhatsApp, type Channel } from './model';
import { useCopy } from './useCopy';

/** Every reason the server can give: a new one does not compile without its text. */
export const REASON_TEXTS: Record<`${ChannelStepReason}`, string> = {
  key_missing: 'Falta elegir la clave de acceso.',
  credential_unreadable: 'No pudimos abrir la clave guardada. Volvé a cargarla en Credenciales externas.',
  key_rejected: 'Meta rechazó la clave. Puede haber vencido: elegí otra.',
  no_account: 'Falta cargar la cuenta de WhatsApp.',
  number_not_in_account: 'Ese número no está en la cuenta de WhatsApp cargada. Revisá los identificadores.',
  not_subscribed: 'La cuenta todavía no le avisa a tu app de los mensajes. Cerrá y tocá «Conectar».',
  no_public_address: 'Todavía no hay una dirección pública segura para darle a Meta. Avisá a Vantegrate.',
  no_app_secret: 'Falta elegir el secreto de la app.',
  not_ours: 'Meta manda los mensajes de este número a otro lado.',
  refused: 'Meta no aceptó el pedido. Revisá los permisos de la clave y los identificadores.',
  unavailable: 'Meta no respondió. Intentá de nuevo en unos minutos.',
  unconfirmed: 'No pudimos confirmarlo: puede que los mensajes ya estén llegando. Probá de nuevo.',
};

export const reasonText = (reason: string | null | undefined) =>
  (reason && (REASON_TEXTS as Record<string, string>)[reason]) || 'No se pudo completar este paso.';

const LOOK = {
  ok: { icon: Check, tone: 'bg-status-success-soft text-status-success', word: 'Listo' },
  failed: { icon: X, tone: 'bg-status-danger-soft text-status-danger', word: 'Falló' },
  unconfirmed: { icon: AlertTriangle, tone: 'bg-status-warning-soft text-status-warning', word: 'Sin confirmar' },
  pending: { icon: Minus, tone: 'bg-surface-alt text-text-muted', word: 'Pendiente' },
};

const TITLES: Record<string, string> = {
  key: 'Clave de acceso',
  number: 'Número y cuenta',
  subscription: 'Enlace con tu app',
  address: 'Llegada de los mensajes',
  firstMessage: 'Primer mensaje',
};

const DONE: Record<string, string> = {
  key: 'La clave de acceso funciona.',
  number: 'Está en la cuenta cargada.',
  subscription: 'Quedó enlazada.',
  address: 'Quedó configurado.',
  firstMessage: 'Ya hay conversaciones por este canal.',
};

function lookOf(step: ChannelStepDto) {
  if (step.reason === 'unconfirmed') return LOOK.unconfirmed;
  return LOOK[step.result as keyof typeof LOOK] ?? LOOK.pending;
}

function detailOf(step: ChannelStepDto, channel: Channel) {
  if (step.result === 'failed') return reasonText(step.reason);
  if (step.result === 'ok') {
    if (step.step === 'number') return channel.customerPhone ?? DONE.number!;
    return DONE[step.step] ?? '';
  }
  return step.step === 'firstMessage'
    ? 'Escribile desde tu celular para probarlo.'
    : 'Se revisa cuando pasa lo anterior.';
}

const WINDOWS = {
  connect: { title: 'Conectar canal', busy: 'Conectando… puede tardar hasta un minuto.' },
  test: { title: 'Probar conexión', busy: 'Revisando… puede tardar hasta un minuto.' },
};

/**
 * What connecting or testing found, step by step. While the call runs the window stays: closing it
 * would lose the answer.
 */
export function OperationModal({
  channel,
  operation,
  pending,
  result,
  error,
  onRetry,
  onManual,
  onClose,
}: {
  channel: Channel;
  operation: Exclude<ChannelOperation, 'disconnect'>;
  pending: boolean;
  result: ChannelOperationDto | undefined;
  error: unknown;
  /** «Probar de nuevo»: the check that changes nothing. */
  onRetry: () => void;
  onManual: () => void;
  onClose: () => void;
}) {
  const copy = WINDOWS[operation];
  const steps = pending ? [] : (result?.steps ?? []);
  const unconfirmed = steps.some((s) => s.reason === 'unconfirmed');
  const manual = isWhatsApp(channel) && channelState(channel) !== 'working';
  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title={copy.title}
      description={`Revisamos «${channel.displayName}» paso a paso.`}
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end">
          <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
            Listo
          </button>
        </div>
      }
    >
      <div className="space-y-4 py-1" aria-busy={pending}>
        {pending ? (
          <p role="status" className="text-sm font-medium text-text-muted">
            {copy.busy}
          </p>
        ) : null}
        {!pending && error ? (
          <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm text-status-danger">
            {channelErrorMessage(error)}
          </p>
        ) : null}
        {unconfirmed ? (
          <p role="status" className="rounded-lg border border-status-warning/30 bg-status-warning-soft p-3 text-sm text-text-main">
            La conexión quedó sin confirmar: puede que los mensajes ya estén llegando.
          </p>
        ) : null}
        {steps.length > 0 ? (
          <SetupRows>
            {steps.map((step) => {
              const { icon: Icon, tone, word } = lookOf(step);
              return (
                <SetupRow
                  key={step.step}
                  lead={
                    <span className={`grid size-8 place-items-center rounded-lg ${tone}`}>
                      <Icon className="size-4" aria-hidden="true" />
                      <span className="sr-only">{word}</span>
                    </span>
                  }
                  title={TITLES[step.step] ?? step.step}
                  detail={detailOf(step, channel)}
                />
              );
            })}
          </SetupRows>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`${setupBtn} max-sm:w-full`} onClick={onRetry} disabled={pending}>
            Probar de nuevo
          </button>
          {manual ? (
            <button type="button" className={`${setupBtn} max-sm:w-full`} onClick={onManual} disabled={pending}>
              Conectarlo a mano
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

export function ManualModal({
  pending,
  data,
  error,
  onClose,
}: {
  pending: boolean;
  data: ChannelManualDto | undefined;
  error: unknown;
  onClose: () => void;
}) {
  const copy = useCopy();
  const value = (label: string, text: string, done: string) => (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <span className="min-w-0 font-semibold text-text-main [overflow-wrap:anywhere]">{text}</span>
      <button type="button" className={`${setupBtn} text-xs`} aria-label={`Copiar ${label}`} onClick={() => void copy(text, done)}>
        Copiar
      </button>
    </div>
  );
  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title="Conectarlo a mano"
      description="Pegá estos dos datos en tu app de Meta."
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end">
          <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
            Listo
          </button>
        </div>
      }
    >
      {pending ? (
        <p role="status" className="py-1 text-sm font-medium text-text-muted">
          Preparando los datos…
        </p>
      ) : error ? (
        <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm text-status-danger">
          {channelErrorMessage(error)}
        </p>
      ) : data ? (
        <div className="space-y-3 py-1 text-sm text-text-main">
          <p className="rounded-lg border border-status-warning/30 bg-status-warning-soft p-3">
            La palabra se muestra una sola vez: copiala y usala ahora.
          </p>
          <ol className="space-y-3">
            <li>
              <b>1. Abrí tu app en Meta.</b>
              <p className="text-text-muted">Entrá en WhatsApp, «Configuración».</p>
            </li>
            <li>
              <b>2. Copiá la dirección.</b>
              {value('la dirección', data.address, 'Dirección copiada.')}
            </li>
            <li>
              <b>3. Copiá la palabra de verificación.</b>
              {value('la palabra de verificación', data.verifyToken, 'Palabra copiada.')}
            </li>
            <li>
              <b>4. Guardá y activá «messages».</b>
              <p className="text-text-muted">Después mandá un mensaje a tu número para probarlo.</p>
            </li>
          </ol>
        </div>
      ) : null}
    </Modal>
  );
}
