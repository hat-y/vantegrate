// ---------------------------------------------------------------------------
// statusVariant.ts — map free-form status strings → StatusBadge tone.
// Case-insensitive; shared by entity list, detail header, and related lists.
// ---------------------------------------------------------------------------

import type { StatusBadgeStatus } from './StatusBadge';

const STATUS_VARIANTS: Record<string, StatusBadgeStatus> = {
  // Activo shares StatusPath navy — not emerald success (reserved for done).
  activo: 'primary',
  inactivo: 'neutral',
  active: 'primary',
  inactive: 'neutral',
  draft: 'warning',
  borrador: 'warning',
  confirmado: 'info',
  confirmed: 'info',
  enviado: 'info',
  shipped: 'info',
  entregado: 'success',
  delivered: 'success',
  cancelado: 'danger',
  cancelled: 'danger',
  canceled: 'danger',
  archived: 'neutral',
  archivado: 'neutral',
};

export function statusVariant(status: string): StatusBadgeStatus {
  const key = status.trim().toLowerCase();
  return STATUS_VARIANTS[key] ?? 'info';
}
