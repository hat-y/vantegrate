'use client';

import React, { useState } from 'react';
import { PhotoWindow } from '@/core/account/photo/PhotoWindow';
import { Avatar } from '@/core/components/ui/Avatar';
import { SetupPanelColumns, setupPanelBtnMain } from '@/core/setup/components/ui';

/** The head of «Mi perfil»: who is signed in, what they hold, their photo and the way to change it. */
export function ProfilePhoto({
  name,
  email,
  photoUrl,
  permissionSet,
  actingAsName,
}: {
  name: string;
  email?: string;
  photoUrl?: string;
  permissionSet?: string;
  actingAsName: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <header>
      <SetupPanelColumns label="Tu cuenta">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-4 sm:gap-5">
            <Avatar name={name} email={email} photoUrl={photoUrl} size="xl" />
            <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
              <p className="font-display text-2xl font-bold">{name}</p>
              {permissionSet ? <p className="text-sm">{permissionSet}</p> : null}
            </div>
            <button type="button" className={`${setupPanelBtnMain} max-sm:w-full`} onClick={() => setOpen(true)}>
              {photoUrl ? 'Cambiar foto' : 'Agregar foto'}
            </button>
          </div>
          {actingAsName ? (
            <p className="mt-4 max-w-[56ch] text-sm text-panel-muted">
              Estás viendo como {actingAsName}: esta es su foto, y si la cambiás queda en su cuenta.
            </p>
          ) : null}
        </div>
      </SetupPanelColumns>
      {open ? (
        <PhotoWindow
          name={name}
          email={email}
          photoUrl={photoUrl}
          actingAsName={actingAsName}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </header>
  );
}
