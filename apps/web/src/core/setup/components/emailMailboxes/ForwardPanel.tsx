'use client';

import React from 'react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { SetupSection } from '../ui';

export function ForwardPanel({ mailbox }: { mailbox: EmailMailboxDto }) {
  const alias = mailbox.aliasAddress;
  return (
    <SetupSection
      id="email-forward"
      title="Cómo reenviar tus correos"
      hint="Tu casilla sigue siendo tuya: configurás el reenvío automático y nosotros solo recibimos lo que reenvíes. No hace falta compartir ninguna contraseña."
    >
      <ol className="space-y-3 text-sm text-text-main">
        <li>
          <b>1. Copiá la dirección de la casilla.</b>
          <p className="text-text-muted">
            {alias ? (
              <span className="break-all font-semibold text-text-main">{alias}</span>
            ) : (
              'Todavía no hay una dirección disponible.'
            )}
          </p>
        </li>
        <li>
          <b>2. Activá el reenvío en tu correo.</b>
          <p className="text-text-muted">
            En Gmail: Configuración, «Reenvío y correo POP/IMAP», «Añadir una dirección de reenvío».
            En Outlook: Configuración, Correo, «Reenvío». Podés reenviar todo o crear un filtro que
            reenvíe solo los correos con facturas.
          </p>
        </li>
        <li>
          <b>3. Confirmá el reenvío.</b>
          <p className="text-text-muted">
            Gmail y Outlook mandan un correo de confirmación con un código. Llega a esta casilla y lo
            ves en la pestaña «Últimos correos», con el botón «Ver código».
          </p>
        </li>
        <li>
          <b>4. Probalo.</b>
          <p className="text-text-muted">
            Mandá un correo con una factura en PDF o imagen. Debería aparecer en «Últimos correos» y,
            si el ingreso a Arconte está activado, en la Mesa de entrada con origen «Correo».
          </p>
        </li>
      </ol>
    </SetupSection>
  );
}
