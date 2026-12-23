'use client';

import React, { useState } from 'react';
import { PhotoWindow } from '@/core/account/photo/PhotoWindow';
import { Avatar } from '@/core/components/ui/Avatar';
import { setupBtn } from '@/core/setup/components/ui';

/** The head of «Mi perfil»: who is signed in, with their photo and the way to change it. The rest of their data is below. */
export function ProfilePhoto({
  name,
  email,
  photoUrl,
  actingAsName,
}: {
  name: string;
  email?: string;
  photoUrl?: string;
  actingAsName: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-border-subtle bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={name} email={email} photoUrl={photoUrl} size="xl" />
        <p className="min-w-0 flex-1 text-base font-semibold text-text-main [overflow-wrap:anywhere]">{name}</p>
        <button type="button" className={`${setupBtn} max-sm:w-full`} onClick={() => setOpen(true)}>
          {photoUrl ? 'Cambiar foto' : 'Agregar foto'}
        </button>
      </div>
      {actingAsName ? (
        <p className="mt-4 text-sm text-text-muted">
          Estás viendo como {actingAsName}: esta es su foto, y si la cambiás queda en su cuenta.
        </p>
      ) : null}
      {open ? (
        <PhotoWindow
          name={name}
          email={email}
          photoUrl={photoUrl}
          actingAsName={actingAsName}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
