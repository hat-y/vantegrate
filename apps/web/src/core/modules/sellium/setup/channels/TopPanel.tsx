'use client';

import React from 'react';
import { shortInstant } from '@/core/setup/components/emailMailboxes/shared';
import { SetupPanel, SetupPanelFacts, setupPanelBtnMain } from '@/core/setup/components/ui';
import { ChannelGlyph } from './ChannelIcon';
import {
  channelState,
  isWhatsApp,
  missingForWhatsApp,
  responderLabel,
  typeLabel,
  type Channel,
  type CompanyKeys,
} from './model';
import { useCopy } from './useCopy';

const list = new Intl.ListFormat('es-AR');

/** The navy panel of a channel: what it is and how it is doing, with the one thing to do next. */
export function TopPanel({
  channel,
  company,
  canUseKeys,
  onConnect,
  onChangeKey,
  onTest,
}: {
  channel: Channel;
  company: CompanyKeys;
  canUseKeys: boolean;
  /** Opens what is missing first, else asks before connecting. */
  onConnect: () => void;
  onChangeKey: () => void;
  onTest: () => void;
}) {
  const copy = useCopy();
  const state = channelState(channel);
  const phone = channel.customerPhone ?? '';

  const button = (label: string, onClick: () => void, disabled = false) => (
    <button type="button" className={`${setupPanelBtnMain} max-sm:w-full`} onClick={onClick} disabled={disabled}>
      {label}
    </button>
  );

  const next = (() => {
    if (!isWhatsApp(channel)) {
      return { subtitle: 'Todavía no se puede configurar desde acá.', action: undefined };
    }
    if (state === 'rejected') {
      return {
        subtitle: 'Meta rechazó la clave: no puede contestar hasta que elijas otra.',
        action: button('Cambiar la clave', onChangeKey, !canUseKeys),
      };
    }
    if (state === 'unconfirmed') {
      return {
        subtitle: 'La conexión quedó sin confirmar: puede que los mensajes ya estén llegando.',
        action: button('Probar conexión', onTest, !canUseKeys),
      };
    }
    if (state === 'working') {
      return {
        subtitle: typeLabel(channel),
        action: phone ? button('Copiar número', () => void copy(phone, 'Número copiado.')) : undefined,
      };
    }
    const missing = missingForWhatsApp(channel, company).map((m) => m.what);
    return {
      subtitle:
        state === 'off'
          ? 'Está desconectado: no recibe ni contesta.'
          : missing.length
            ? `Falta cargar ${list.format(missing)}.`
            : 'Está todo cargado: falta conectarlo.',
      action: button('Conectar', onConnect, !canUseKeys),
    };
  })();

  const facts: [string, string][] = [
    ['Quién contesta', responderLabel(channel)],
    [
      'Último mensaje',
      channel.figures.lastCustomerMessageAt ? shortInstant(channel.figures.lastCustomerMessageAt) : 'Nunca',
    ],
    ['Conversaciones este mes', String(channel.figures.conversationsThisMonth)],
    ['Sin respuesta', String(channel.figures.unanswered)],
  ];

  return (
    <div className="[overflow-wrap:anywhere]">
      <SetupPanel id="channel-summary" icon={<ChannelGlyph channel={channel.channel} className="size-6 text-primary" />} title={phone || typeLabel(channel)} {...next}>
        <SetupPanelFacts facts={facts} />
      </SetupPanel>
    </div>
  );
}
