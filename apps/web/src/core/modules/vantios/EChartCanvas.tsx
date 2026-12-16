'use client';

import React, { useEffect, useRef } from 'react';
import type { EChartsType } from 'echarts/core';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import { ensureEChartsRegistered } from './echartsTheme';

export interface EChartCanvasProps {
  option: ECBasicOption;
  className?: string;
  ariaLabel: string;
  /** Invoked when the underlying ECharts instance is ready or disposed (e.g. for PNG export). */
  onChartInstance?: (instance: EChartsType | null) => void;
}

function hasCanvas2DContext(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    return typeof probe.getContext === 'function' && Boolean(probe.getContext('2d'));
  } catch {
    return false;
  }
}

export function EChartCanvas({
  option,
  className,
  ariaLabel,
  onChartInstance,
}: EChartCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const onInstanceRef = useRef(onChartInstance);
  useEffect(() => {
    onInstanceRef.current = onChartInstance;
  }, [onChartInstance]);

  useEffect(() => {
    const dom = hostRef.current;
    if (!dom || !hasCanvas2DContext()) return;
    const echarts = ensureEChartsRegistered();
    const chart = echarts.init(dom);
    chartRef.current = chart;
    onInstanceRef.current?.(chart);

    const observer =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            if (!chart.isDisposed()) chart.resize();
          })
        : null;
    observer?.observe(dom);

    return () => {
      observer?.disconnect();
      onInstanceRef.current?.(null);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed()) return;
    chart.setOption(option, true);
  }, [option]);

  return (
    <div
      ref={hostRef}
      className={className}
      role="img"
      aria-label={ariaLabel}
    />
  );
}
