'use client';

import { useEffect, useRef, useState } from 'react';
import { listPermissionSetAssignments, listPermissionSetGroups } from '../../permissions/client';
import type { PermissionSetGroupDto } from '../../permissions/types';

/** What the API says about one set: people assigned directly and the groups that include it. */
export type SetUsage = { people: number; groups: string[] };

function groupsWith(groups: PermissionSetGroupDto[], setKey: string): string[] {
  return groups
    .filter((g) => g.componentSets.some((c) => c.key === setKey))
    .map((g) => g.label || g.key);
}

export async function loadSetUsage(setKey: string): Promise<SetUsage> {
  const [assignments, groups] = await Promise.all([
    listPermissionSetAssignments(setKey),
    listPermissionSetGroups(),
  ]);
  return { people: assignments.length, groups: groupsWith(groups, setKey) };
}

/**
 * Direct assignments (one call per set) and group membership (one call) of every set.
 * A set whose data could not be read is absent from the map: the list shows «—», never a made-up 0.
 */
export function usePermissionSetUsage(setKeys: readonly string[]): Map<string, SetUsage> {
  const [usage, setUsage] = useState<Map<string, SetUsage>>(new Map());
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  const signature = setKeys.join('\n');

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const missing = signature.split('\n').filter((k) => k && !asked.current.has(k));
    if (missing.length === 0) return;
    for (const k of missing) asked.current.add(k);
    void (async () => {
      const groups = await listPermissionSetGroups().catch(() => null);
      const rows = await Promise.all(
        missing.map(async (setKey) => {
          try {
            const people = (await listPermissionSetAssignments(setKey)).length;
            if (!groups) return null;
            return [setKey, { people, groups: groupsWith(groups, setKey) }] as const;
          } catch {
            return null;
          }
        }),
      );
      if (!mounted.current) return;
      setUsage((prev) => {
        const next = new Map(prev);
        for (const r of rows) if (r) next.set(r[0], r[1]);
        return next;
      });
    })();
  }, [signature]);

  return usage;
}
