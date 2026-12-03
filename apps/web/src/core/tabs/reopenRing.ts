import type { Tab } from './types';

const MAX_RING = 10;

let ring: Tab[] = [];

/** Push a closed tab onto the ring. Newest-first. Caps at MAX_RING. */
export function pushToRing(tab: Tab): void {
  ring.unshift(tab);
  if (ring.length > MAX_RING) {
    ring.length = MAX_RING;
  }
}

/** Pop the most-recently-closed tab. Returns undefined if empty. */
export function popFromRing(): Tab | undefined {
  return ring.shift();
}

/** Empty the ring (called by useLogoutCleanup on logout and on hydrate). */
export function clearRing(): void {
  ring = [];
}

/** Current size. Test helper. */
export function ringSize(): number {
  return ring.length;
}

/** Test helper: replace the ring with a known value. */
export function _setRingForTest(value: Tab[]): void {
  ring = value.slice(0, MAX_RING);
}

/** Test helper: snapshot the current ring. */
export function _getRingSnapshotForTest(): readonly Tab[] {
  return ring.slice();
}
