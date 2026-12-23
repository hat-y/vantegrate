'use client';

import React from 'react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { setupBtn } from '../ui';
import { Address } from './StatusPanel';

export function ForwardModal({ mailbox, onClose }: { mailbox: EmailMailboxDto; onClose: () => void }) {
  const alias = mailbox.aliasAddress;
  return (
    <Modal
      open
      onClose={onClose}
      title="Cómo reenviar tus correos"
      description="Tu casilla sigue siendo tuya: solo recibimos lo que reenvíes."
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end">
          <button type="button" className={setupBtn} onClick={onClose}>
            Listo
          </button>
        </div>
      }
    >
      <ol className="space-y-3 py-1 text-sm text-text-main">
        <li>
          <b>1. Copiá la dirección para reenviar.</b>
          <p className="text-text-muted">
            {alias ? (
              <span className="font-semibold text-text-main">
                <Address value={alias} />
              </span>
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
            ves en «Últimos correos» de esta casilla, con el botón «Ver código».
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
    </Modal>
  );
}
