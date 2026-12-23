import React from 'react';

/** The sign-in screen as the team sees it, drawn small. */
export function LoginPreview({ name, logoSrc }: { name: string; logoSrc: string | null }) {
  return (
    <div className="rounded-lg bg-surface-alt p-4">
      <div className="space-y-3 rounded-lg border border-border-subtle bg-surface p-4 text-center">
        {logoSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoSrc} alt="" aria-hidden="true" className="mx-auto h-10 w-auto max-w-[180px] object-contain" />
        ) : null}
        <p className="text-base font-semibold text-text-main [overflow-wrap:anywhere]">
          Iniciá sesión en {name || 'tu organización'}
        </p>
        <div aria-hidden="true" className="space-y-2 text-left text-sm text-text-muted">
          <div className="rounded-lg border border-border-subtle px-3 py-1">Correo</div>
          <div className="rounded-lg border border-border-subtle px-3 py-1">Contraseña</div>
          <div className="rounded-lg bg-primary px-3 py-2 text-center font-semibold text-surface">Entrar</div>
        </div>
      </div>
    </div>
  );
}
