'use client';

import { useState } from 'react';

interface Segment {
  label: string;
  count: number;
  color: string;
  badgeBg: string;
  badgeText: string;
}

const SEGMENTS: Segment[] = [
  { label: 'Completados', count: 540, color: '#10B981', badgeBg: 'bg-status-success-soft', badgeText: 'text-status-success' },
  { label: 'En Proceso', count: 210, color: '#3B82F6', badgeBg: 'bg-status-info-soft', badgeText: 'text-status-info' },
  { label: 'Pendientes', count: 104, color: '#f59e0b', badgeBg: 'bg-status-warning-soft', badgeText: 'text-status-warning' },
];

export default function DistributionDonutChart() {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const total = SEGMENTS.reduce((sum, s) => sum + s.count, 0);

  // Donut SVG parameters
  const size = 160;
  const strokeWidth = 20;
  const center = size / 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  // Pure prefix sum: each slice starts where the previous ones end, so the
  // offsets are derived without mutating a render-time accumulator.
  const slices = SEGMENTS.map((s, idx) => {
    const pct = s.count / total;
    const dash = pct * circumference;
    const offset = SEGMENTS.slice(0, idx).reduce(
      (sum, previous) => sum + (previous.count / total) * circumference,
      0,
    );
    return { ...s, pct, dash, offset, idx };
  });

  const activeSegment = hoveredIdx !== null ? SEGMENTS[hoveredIdx] : null;

  return (
    <div className="bg-surface border border-border-subtle rounded-xl shadow-sm flex flex-col overflow-hidden h-full">
      <div className="p-5 border-b border-border-subtle bg-surface flex justify-between items-center">
        <div>
          <h2 className="text-lg font-semibold text-text-main tracking-tight">Distribución de Pedidos</h2>
          <p className="text-xs text-text-muted mt-0.5">Estado general de operaciones</p>
        </div>
      </div>

      <div className="p-6 flex-1 flex flex-col items-center justify-center gap-6">
        {/* Donut Graphic Container */}
        <div className="relative w-44 h-44 flex items-center justify-center">
          <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full transform -rotate-90">
            {slices.map((slice) => {
              const isHovered = hoveredIdx === slice.idx;
              return (
                <circle
                  key={slice.idx}
                  cx={center}
                  cy={center}
                  r={radius}
                  fill="transparent"
                  stroke={slice.color}
                  strokeWidth={isHovered ? strokeWidth + 4 : strokeWidth}
                  strokeDasharray={`${slice.dash} ${circumference - slice.dash}`}
                  strokeDashoffset={-slice.offset}
                  className="transition-all duration-200 cursor-pointer origin-center"
                  onMouseEnter={() => setHoveredIdx(slice.idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              );
            })}
          </svg>

          {/* Center Text Readout */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-2xl font-extrabold text-text-main font-mono leading-none">
              {activeSegment ? activeSegment.count : total}
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mt-1">
              {activeSegment ? activeSegment.label : 'Pedidos Totales'}
            </span>
          </div>
        </div>

        {/* Legend */}
        <div className="w-full space-y-2.5 pt-2 border-t border-border-subtle">
          {slices.map((s) => {
            const isHovered = hoveredIdx === s.idx;
            const pctText = `${(s.pct * 100).toFixed(1)}%`;
            return (
              <div
                key={s.idx}
                onMouseEnter={() => setHoveredIdx(s.idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className={`flex items-center justify-between p-2 rounded-lg transition-colors cursor-pointer ${
                  isHovered ? 'bg-surface-alt' : 'hover:bg-surface-alt/50'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-xs font-semibold text-text-main">{s.label}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold font-mono text-text-main">{s.count}</span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${s.badgeBg} ${s.badgeText}`}>
                    {pctText}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
