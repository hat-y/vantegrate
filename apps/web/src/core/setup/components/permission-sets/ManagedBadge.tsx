import React from 'react';
import { GitBranch } from 'lucide-react';

export const MANAGED_LABEL = 'Gestionado desde el repositorio';

/** Marks a set whose grants `provision` keeps exactly as the tenant file says (`managed = true`). */
export function ManagedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">
      <GitBranch aria-hidden="true" className="size-3" />
      {MANAGED_LABEL}
    </span>
  );
}

/** Why the grants of a managed set cannot be edited here. */
export function ManagedNotice() {
  return (
    <p
      role="note"
      className="rounded-lg border border-border-subtle bg-surface-alt px-4 py-3 text-sm text-text-main"
    >
      <b>{MANAGED_LABEL}.</b> Los permisos de este conjunto se cambian editando el archivo del
      cliente en <code>deploy/tenants/</code> y se aplican al mergear. Acá no se pueden editar ni
      eliminar; las personas asignadas sí.
    </p>
  );
}
