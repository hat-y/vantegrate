import React from 'react';
import { Lock } from 'lucide-react';

export const MANAGED_LABEL = 'Del sistema';

/** Marks a read-only standard permission set whose grants cannot be modified directly. */
export function ManagedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">
      <Lock aria-hidden="true" className="size-3" />
      {MANAGED_LABEL}
    </span>
  );
}

/** Explains why the grants of a read-only set cannot be edited directly. */
export function ManagedNotice() {
  return (
    <p
      role="note"
      className="rounded-lg border border-border-subtle bg-surface-alt px-4 py-3 text-sm text-text-main"
    >
      <b>Conjunto {MANAGED_LABEL.toLowerCase()}.</b> Este conjunto de permisos es de solo lectura y
      no se puede modificar ni eliminar. Podés gestionar las personas asignadas o clonarlo para
      personalizar permisos.
    </p>
  );
}
