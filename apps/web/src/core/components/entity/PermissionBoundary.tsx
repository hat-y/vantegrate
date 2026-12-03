// ---------------------------------------------------------------------------
// PermissionBoundary — RSC gate for a single capability on a table.
//
// Does NOT call resolveTablePermissions itself. EntityScreen resolves once
// and passes `permissions`; this boundary only decides hide vs disable.
// ---------------------------------------------------------------------------

import type { ReactNode } from 'react';
import type {
  Capability,
  ResolvedTablePermissions,
} from '@/custom/lib/permissions/types';

export interface PermissionBoundaryProps {
  capability: Capability;
  table: string;
  permissions: ResolvedTablePermissions;
  children: ReactNode;
  fallback?: ReactNode;
  mode?: 'hide' | 'disable';
}

function hasCapability(
  permissions: ResolvedTablePermissions,
  capability: Capability,
): boolean {
  switch (capability) {
    case 'read':
      return permissions.canRead;
    case 'create':
      return permissions.canCreate;
    case 'edit':
      return permissions.canEdit;
    case 'delete':
      return permissions.canDelete;
  }
}

function DefaultFallback({
  table,
  profile,
}: {
  table: string;
  profile: string;
}) {
  return (
    <div
      className="rounded-xl border border-border-subtle bg-surface px-6 py-10 text-center shadow-card"
      data-testid="permission-empty-state"
    >
      <h2 className="font-display text-lg font-semibold text-text-main">
        Sin permisos para ver este registro
      </h2>
      <p className="mt-2 text-sm text-text-muted">
        Tu perfil actual ({profile}) no tiene acceso de lectura a la tabla{' '}
        {table}. Volvé al espacio de trabajo o contactá a un administrador.
      </p>
    </div>
  );
}

export default function PermissionBoundary({
  capability,
  table,
  permissions,
  children,
  fallback,
  mode = 'hide',
}: PermissionBoundaryProps) {
  const allowed = hasCapability(permissions, capability);

  if (allowed) {
    return <>{children}</>;
  }

  if (mode === 'disable') {
    return (
      <div
        aria-disabled="true"
        title={`Sin permiso de ${capability} en ${table}`}
        className="pointer-events-none opacity-60"
        data-testid="permission-boundary-disabled"
      >
        {children}
      </div>
    );
  }

  return (
    <>
      {fallback ?? (
        <DefaultFallback table={table} profile={permissions.profile} />
      )}
    </>
  );
}
