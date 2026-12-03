'use client';

// ---------------------------------------------------------------------------
// EntitySuccessBanner.tsx — neutral status banner shown after a successful
// create or edit, fed by the ?fresh=1 query marker.
//
// Slice 4 of feat/entity-form-prod-readiness. EntityForm.actions now
// redirects the user to /sellium/<slug>/<recordId>?fresh=1 after create
// or edit. EntityScreen reads that marker and renders this banner ABOVE
// the EntityForm when the marker is present and a record is loaded.
//
// Self-dismissing: on mount, the banner schedules a router.replace to the
// bare pathname. The marker is consumed by the URL rewrite, so reloading
// the page does not re-show the banner.
//
// Uses status-success tokens (AA on soft fill) so save confirmation reads
// as system feedback, not a muted surface-alt strip.
// ---------------------------------------------------------------------------

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface EntitySuccessBannerProps {
  /**
   * Pre-derived human label for the record. The parent (EntityScreen)
   * computes this via recordDisplayLabel so the banner itself stays a
   * pure presentational component and does not need the schema.
   */
  label: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function EntitySuccessBanner({
  label,
}: EntitySuccessBannerProps) {
  const router = useRouter();
  const pathname = usePathname();

  // Consume the ?fresh=1 marker on mount. usePathname already strips the
  // query string, so router.replace(pathname) is a same-path, no-query
  // navigation that drops the marker. Empty deps keep the call to a
  // single on-mount dispatch; subsequent renders do not re-fire it.
  useEffect(() => {
    const target = pathname ?? '';
    router.replace(target, { scroll: false });
    // We intentionally depend on nothing — the on-mount behavior is the
    // contract, and the closed-over router/pathname are stable for the
    // lifetime of the banner (it is rendered exactly once per page load).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="entity-success-banner"
      className="bg-status-success-soft border border-status-success/30 text-status-success px-4 py-2.5 rounded-md text-sm font-medium"
    >
      Listo. Se guardó «{label}».
    </div>
  );
}