// Transitional fallback for GET /api/permissions/[profile] only.
// Operate object CRUD uses /api/auth/me grants (capabilitiesFromGrants),
// not this profile matrix.

import type { Capability, CapabilityMap } from './types';

export const SEED_VERSION = '2026-08-05';

function buildMatrix(profile: 'admin' | 'agent' | 'user'): CapabilityMap {
  const base: Record<string, Set<Capability>> = {
    Category: new Set<Capability>(),
    Customer: new Set<Capability>(),
    Product: new Set<Capability>(),
    Order: new Set<Capability>(),
  };

  if (profile === 'admin') {
    base.Category = new Set<Capability>(['read', 'create', 'edit', 'delete']);
    base.Customer = new Set<Capability>(['read', 'create', 'edit', 'delete']);
    base.Product = new Set<Capability>(['read', 'create', 'edit', 'delete']);
    base.Order = new Set<Capability>(['read', 'create', 'edit', 'delete']);
  } else if (profile === 'agent') {
    base.Category = new Set<Capability>(['read', 'edit']);
    base.Customer = new Set<Capability>(['read', 'edit']);
    base.Product = new Set<Capability>(['read', 'edit']);
    base.Order = new Set<Capability>(['read', 'edit']);
  } else {
    base.Category = new Set<Capability>(['read']);
    base.Customer = new Set<Capability>(['read']);
    base.Product = new Set<Capability>(['read']);
    base.Order = new Set<Capability>(['read']);
  }
  return base;
}

/**
 * Returns the hard-coded capability map for a profile.
 * Used as a fallback when the upstream `/api/permissions/[profile]`
 * returns 5xx or times out. A `404` from the upstream is NOT a
 * fallback case -- it means "no override" and resolves to deny-by-default.
 */
export function seedPermissions(profile: 'admin' | 'agent' | 'user'): CapabilityMap {
  return buildMatrix(profile);
}
