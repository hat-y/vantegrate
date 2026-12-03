'use client';

import { useState } from 'react';

interface DataPoint {
  label: string;
  value: number;
  secondaryValue?: number;
}

const DATA_SETS: Record<string, DataPoint[]> = {
  '7d': [
    { label: 'Lun', value: 3400, secondaryValue: 2800 },
    { label: 'Mar', value: 4800, secondaryValue: 3100 },
    { label: 'Mié', value: 4100, secondaryValue: 3900 },
    { label: 'Jue', value: 6900, secondaryValue: 4200 },
    { label: 'Vie', value: 5800, secondaryValue: 4900 },
    { label: 'Sáb', value: 8900, secondaryValue: 6100 },
    { label: 'Dom', value: 7600, secondaryValue: 5400 },
  ],
  '30d': [
    { label: 'Sem 1', value: 18400, secondaryValue: 14200 },
    { label: 'Sem 2', value: 24600, secondaryValue: 19800 },
    { label: 'Sem 3', value: 21900, secondaryValue: 17500 },
    { label: 'Sem 4', value: 31500, secondaryValue: 25400 },
  ],
  '12m': [
    { label: 'Ene', value: 65000, secondaryValue: 48000 },
    { label: 'Feb', value: 72000, secondaryValue: 53000 },
    { label: 'Mar', value: 89000, secondaryValue: 61000 },
    { label: 'Abr', value: 81000, secondaryValue: 67000 },
    { label: 'May', value: 95000, secondaryValue: 74000 },
    { label: 'Jun', value: 110000, secondaryValue: 88000 },
    { label: 'Jul', value: 124500, secondaryValue: 95000 },
  ],
};

function formatCurrency(val: number): string {
  return `$ ${val.toLocaleString('es-AR')}`;
}

// Generate smooth cubic Bezier SVG path string from points array
function getSmoothPath(points: { x: number; y: number }[]): string {
  if (points.length < 2) return '';
  let d = `M ${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cpX = (p0.x + p1.x) / 2;
    d += ` C ${cpX},${p0.y} ${cpX},${p1.y} ${p1.x},${p1.y}`;
  }
  return d;
}

export default function AreaTrendChart() {
  const [range, setRange] = useState<'7d' | '30d' | '12m'>('7d');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const data = DATA_SETS[range];
  const maxValue = Math.max(...data.map((d) => d.value)) * 1.15; // Padding at top

  // Dimensions
  const width = 700;
  const height = 260;
  const paddingX = 40;
  const paddingTop = 20;
  const paddingBottom = 40;

  const chartWidth = width - paddingX * 2;
  const chartHeight = height - paddingTop - paddingBottom;

  const points = data.map((d, i) => {
    const x = paddingX + (i / (data.length - 1)) * chartWidth;
    const y = height - paddingBottom - (d.value / maxValue) * chartHeight;
    return { x, y, data: d };
  });

  const linePath = getSmoothPath(points);

  // Closed path for SVG area gradient fill
  const areaPath = `${linePath} L ${points[points.length - 1].x},${height - paddingBottom} L ${points[0].x},${height - paddingBottom} Z`;

  const activePoint = hoveredIndex !== null ? points[hoveredIndex] : points[points.length - 1];

  return (
    <div className="bg-surface border border-border-subtle rounded-xl shadow-sm overflow-hidden flex flex-col">
      {/* Header with Range Switcher */}
      <div className="p-5 border-b border-border-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface">
        <div>
          <h2 className="text-lg font-semibold text-text-main tracking-tight">Evolución de Ingresos</h2>
          <p className="text-xs text-text-muted mt-0.5">Rendimiento comercial y métricas de ventas</p>
        </div>
        <div className="flex items-center gap-1.5 bg-surface-alt p-1 rounded-lg border border-border-subtle shrink-0 self-start sm:self-auto">
          {(['7d', '30d', '12m'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => {
                setRange(r);
                setHoveredIndex(null);
              }}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                range === r
                  ? 'bg-surface text-primary shadow-xs'
                  : 'text-text-muted hover:text-text-main'
              }`}
            >
              {r === '7d' ? '7 días' : r === '30d' ? '30 días' : '12 meses'}
            </button>
          ))}
        </div>
      </div>

      {/* Main Interactive Chart Section */}
      <div className="p-6 relative bg-gradient-to-b from-surface via-surface to-surface-alt/20">
        {/* Floating Metrics Header */}
        <div className="mb-4 flex items-baseline gap-3">
          <span className="text-3xl font-extrabold text-text-main tracking-tight font-mono">
            {formatCurrency(activePoint.data.value)}
          </span>
          <span className="text-xs font-semibold text-text-muted">
            en <strong className="text-text-main font-semibold">{activePoint.data.label}</strong>
          </span>
        </div>

        {/* SVG Container */}
        <div className="relative w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto overflow-visible"
            style={{ minWidth: '500px' }}
          >
            <defs>
              {/* Primary Area Gradient */}
              <linearGradient id="areaGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.25" />
                <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Horizontal Gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((pct, i) => {
              const y = paddingTop + pct * chartHeight;
              return (
                <line
                  key={i}
                  x1={paddingX}
                  y1={y}
                  x2={width - paddingX}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
              );
            })}

            {/* Area Fill */}
            <path d={areaPath} fill="url(#areaGradient)" />

            {/* Smooth Bezier Line */}
            <path
              d={linePath}
              fill="none"
              stroke="var(--primary)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="transition-all duration-300"
            />

            {/* Hover Vertical Guideline */}
            {hoveredIndex !== null && (
              <line
                x1={points[hoveredIndex].x}
                y1={paddingTop}
                x2={points[hoveredIndex].x}
                y2={height - paddingBottom}
                stroke="var(--primary)"
                strokeOpacity="0.4"
                strokeDasharray="3 3"
                strokeWidth="1.5"
              />
            )}

            {/* Data Points and Interactivity */}
            {points.map((pt, i) => {
              const isHovered = hoveredIndex === i;
              return (
                <g key={i} className="cursor-pointer">
                  {/* Outer glow ring on hover */}
                  {isHovered && (
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="10"
                      fill="var(--primary)"
                      fillOpacity="0.2"
                      className="animate-ping"
                    />
                  )}

                  {/* Core Point Circle */}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isHovered ? 6 : 4}
                    fill={isHovered ? 'var(--primary)' : 'var(--surface)'}
                    stroke="var(--primary)"
                    strokeWidth={isHovered ? 3 : 2}
                    className="transition-all duration-150"
                  />

                  {/* Invisible Hitbox for Mouse Events */}
                  <rect
                    x={pt.x - 25}
                    y={paddingTop}
                    width={50}
                    height={chartHeight}
                    fill="transparent"
                    onMouseEnter={() => setHoveredIndex(i)}
                    onMouseLeave={() => setHoveredIndex(null)}
                  />

                  {/* X-Axis Labels */}
                  <text
                    x={pt.x}
                    y={height - 12}
                    textAnchor="middle"
                    className={`text-[11px] font-semibold transition-colors ${
                      isHovered ? 'fill-primary font-bold' : 'fill-text-muted'
                    }`}
                  >
                    {pt.data.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
