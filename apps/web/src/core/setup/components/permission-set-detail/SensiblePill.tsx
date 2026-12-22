import React from 'react';

const MEANS = 'Permiso delicado: borra datos, alcanza registros de otras personas o no se puede deshacer';

/** «sensible»: the permission can delete data, expose other people's records or cannot be undone. */
export function SensiblePill() {
  return (
    <span
      role="img"
      aria-label={MEANS}
      title={MEANS}
      className="inline-flex items-center rounded-full border border-status-warning bg-status-warning/15 px-2 py-0.5 text-xs font-semibold text-text-main"
    >
      sensible
    </span>
  );
}
