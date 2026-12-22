'use client';

import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * `false` while this component hydrates, so it repeats the server markup even when its Suspense
 * boundary hydrates after the app already read the browser; `true` before the next paint.
 */
export function useMounted(): boolean {
  const onClient = useSyncExternalStore(subscribe, () => true, () => false);
  const [mounted, setMounted] = useState(onClient);
  // A layout effect on purpose: the browser values must be in place before the first paint.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useLayoutEffect(() => setMounted(true), []);
  return mounted;
}
