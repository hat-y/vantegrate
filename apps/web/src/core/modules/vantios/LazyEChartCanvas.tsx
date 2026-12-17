'use client';

import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { EChartCanvasProps } from './EChartCanvas';

const EChartCanvasLazy = lazy(() =>
  import('./EChartCanvas').then((mod) => ({ default: mod.EChartCanvas })),
);

export interface LazyEChartCanvasProps extends EChartCanvasProps {
  /** Defer mounting the heavy ECharts canvas until the card approaches the viewport. */
  deferUntilVisible?: boolean;
}

export function LazyEChartCanvas({
  deferUntilVisible = false,
  className,
  ...rest
}: LazyEChartCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    () => !deferUntilVisible || typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (!deferUntilVisible || visible || typeof IntersectionObserver === 'undefined') return;
    const node = hostRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [deferUntilVisible, visible]);

  if (!visible) {
    return <div ref={hostRef} className={className} aria-hidden="true" />;
  }

  return (
    <Suspense fallback={<div className={className} aria-hidden="true" />}>
      <EChartCanvasLazy className={className} {...rest} />
    </Suspense>
  );
}
